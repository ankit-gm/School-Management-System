#!/usr/bin/env bash
set -euo pipefail

# Encrypted PostgreSQL logical backup script (Phase 4 Item 6).
# Uses authenticated streaming AES-256-GCM (PBKDF2-SHA256 600,000 iters + 16B GCM auth tag).
#
# Usage:
#   BACKUP_ENCRYPTION_KEY="..." BACKUP_DATABASE_URL="postgresql://sms_backup:..." ./scripts/ops/backup-db.sh [output-dir]
#
# Stores:
#   <output-dir>/sms_backup_<utc>.dump.enc
#   <output-dir>/sms_backup_<utc>.dump.enc.sha256
#   <output-dir>/sms_backup_<utc>.meta.json

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUTPUT_DIR="${1:-./backups}"
# Logical pg_dump across tables with FORCE ROW LEVEL SECURITY requires a dedicated
# read-only backup role with BYPASSRLS (sms_backup) or managed volume snapshots.
# Runtime role sms_app (NOBYPASSRLS) and sms_migrator must never carry BYPASSRLS.
DB_URL="${BACKUP_DATABASE_URL:-${DIRECT_MIGRATION_URL:-${DATABASE_URL:-}}}"
ENC_KEY="${BACKUP_ENCRYPTION_KEY:-}"

if [[ -z "$DB_URL" ]]; then
  echo "ERROR: BACKUP_DATABASE_URL, DIRECT_MIGRATION_URL, or DATABASE_URL must be set" >&2
  exit 1
fi

if [[ -z "$ENC_KEY" || ${#ENC_KEY} -lt 16 ]]; then
  echo "ERROR: BACKUP_ENCRYPTION_KEY must be set (>= 16 chars) from KMS/Vault" >&2
  exit 1
fi

for cmd in pg_dump psql node; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: Required command '$cmd' not found in PATH" >&2
    exit 1
  fi
done

hash_file() {
  local target="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$target" | awk '{print $1}'
  else
    shasum -a 256 "$target" | awk '{print $1}'
  fi
}

mkdir -p "$OUTPUT_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BASE_NAME="sms_backup_${STAMP}"
ENC_FILE="${OUTPUT_DIR}/${BASE_NAME}.dump.enc"
SHA_FILE="${ENC_FILE}.sha256"
META_FILE="${OUTPUT_DIR}/${BASE_NAME}.meta.json"

START_MS="$(node -e 'console.log(Date.now())')"

LIBPQ_URL="$(node -e 'const u = new URL(process.argv[1]); u.searchParams.delete("schema"); console.log(u.toString());' "$DB_URL")"

export BACKUP_ENCRYPTION_KEY="$ENC_KEY"
pg_dump "$LIBPQ_URL" --format=custom --no-owner --no-acl \
  | node "${SCRIPT_DIR}/backup-crypto.mjs" encrypt "$ENC_FILE"

SHA256="$(hash_file "$ENC_FILE")"
printf '%s  %s\n' "$SHA256" "$(basename "$ENC_FILE")" > "$SHA_FILE"

BYTES="$(wc -c < "$ENC_FILE" | tr -d ' ')"
ROW_COUNTS="$(psql "$LIBPQ_URL" -At -F '|' -c "
  SELECT
    current_database(),
    (SELECT count(*) FROM users),
    (SELECT count(*) FROM students),
    (SELECT count(*) FROM attendance_records),
    (SELECT count(*) FROM audit_logs),
    (SELECT count(*) FROM data_privacy_requests);
")"

END_MS="$(node -e 'console.log(Date.now())')"
DURATION_MS="$((END_MS - START_MS))"

IFS='|' read -r DB_NAME USERS_COUNT STUDENTS_COUNT ATT_COUNT AUDIT_COUNT DSAR_COUNT <<< "$ROW_COUNTS"

cat > "$META_FILE" <<EOF
{
  "backupFile": "$(basename "$ENC_FILE")",
  "sha256": "${SHA256}",
  "cipher": "aes-256-gcm-pbkdf2-sha256-600000",
  "createdAtUtc": "${STAMP}",
  "sourceDatabase": "${DB_NAME}",
  "encryptedBytes": ${BYTES},
  "durationMs": ${DURATION_MS},
  "snapshotCounts": {
    "users": ${USERS_COUNT},
    "students": ${STUDENTS_COUNT},
    "attendanceRecords": ${ATT_COUNT},
    "auditLogs": ${AUDIT_COUNT},
    "dataPrivacyRequests": ${DSAR_COUNT}
  }
}
EOF

echo "BACKUP_OK file=${ENC_FILE} bytes=${BYTES} sha256=${SHA256} durationMs=${DURATION_MS}"
