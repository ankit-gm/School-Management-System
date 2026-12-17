#!/usr/bin/env bash
set -euo pipefail

# Encrypted backup restore & verification drill script (Phase 4 Item 6).
# Uses authenticated AES-256-GCM decryption and replays external append-only
# DPDP erasure manifest ledger entries against an ISOLATED SCRATCH DATABASE.
#
# Usage:
#   BACKUP_ENCRYPTION_KEY="..." DIRECT_ADMIN_URL="postgresql://sms_migrator:...@localhost:5432/postgres" \
#     ./scripts/ops/restore-drill.sh <encrypted-dump> [scratch-db-name] [external-erasure-ledger]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENC_FILE="${1:-}"
SCRATCH_DB="${2:-sms_restore_drill}"
MANIFEST_PATH="${3:-}"
ADMIN_URL="${DIRECT_ADMIN_URL:-${DIRECT_MIGRATION_URL:-}}"
ENC_KEY="${BACKUP_ENCRYPTION_KEY:-}"

if [[ -z "$ENC_FILE" || ! -f "$ENC_FILE" ]]; then
  echo "ERROR: Encrypted dump path is required and must exist" >&2
  exit 1
fi

if [[ -z "$ADMIN_URL" ]]; then
  echo "ERROR: DIRECT_ADMIN_URL or DIRECT_MIGRATION_URL must be set" >&2
  exit 1
fi

if [[ -z "$ENC_KEY" || ${#ENC_KEY} -lt 16 ]]; then
  echo "ERROR: BACKUP_ENCRYPTION_KEY must be set (>= 16 chars)" >&2
  exit 1
fi

if [[ ! "$SCRATCH_DB" =~ ^[a-zA-Z0-9_]+$ ]]; then
  echo "ERROR: Scratch database name must match ^[a-zA-Z0-9_]+$" >&2
  exit 1
fi

case "$SCRATCH_DB" in
  sms_db|sms_bench|postgres|template0|template1|production|prod)
    echo "ERROR: Refusing to drop/recreate protected database '$SCRATCH_DB'" >&2
    exit 1
    ;;
esac

for cmd in pg_restore psql node pnpm; do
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

now_ms() {
  node -e 'console.log(Date.now())'
}

WORK_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

PLAIN_DUMP="${WORK_DIR}/restore.dump"
SHA_FILE="${ENC_FILE}.sha256"

MAINT_URL="$(node -e '
  const u = new URL(process.argv[1]);
  u.searchParams.delete("schema");
  u.pathname = "/postgres";
  console.log(u.toString());
' "$ADMIN_URL")"

SCRATCH_MIGRATOR_URL="$(node -e '
  const u = new URL(process.argv[1]);
  u.searchParams.delete("schema");
  u.pathname = "/" + process.argv[2];
  console.log(u.toString());
' "$ADMIN_URL" "$SCRATCH_DB")"

DRILL_T0="$(now_ms)"

# 1. Verify SHA-256 integrity if sidecar exists
if [[ -f "$SHA_FILE" ]]; then
  EXPECTED_SHA="$(awk '{print $1}' "$SHA_FILE")"
  ACTUAL_SHA="$(hash_file "$ENC_FILE")"
  if [[ "$EXPECTED_SHA" != "$ACTUAL_SHA" ]]; then
    echo "ERROR: SHA-256 mismatch for $ENC_FILE (expected=$EXPECTED_SHA actual=$ACTUAL_SHA)" >&2
    exit 1
  fi
  echo "[1/6] SHA-256 checksum verified: ${ACTUAL_SHA}"
else
  echo "[1/6] Sidecar .sha256 not found; skipping pre-decrypt checksum check (GCM tag still enforced)"
fi

# 2. Decrypt & authenticate archive via AES-256-GCM
T_DEC_0="$(now_ms)"
export BACKUP_ENCRYPTION_KEY="$ENC_KEY"
node "${SCRIPT_DIR}/backup-crypto.mjs" decrypt "$ENC_FILE" "$PLAIN_DUMP"
T_DEC_1="$(now_ms)"
echo "[2/6] Decrypted and authenticated AES-256-GCM archive in $((T_DEC_1 - T_DEC_0)) ms"

# 3. Create clean scratch database
T_REST_0="$(now_ms)"
psql "$MAINT_URL" -v ON_ERROR_STOP=1 -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${SCRATCH_DB}' AND pid <> pg_backend_pid();" >/dev/null
psql "$MAINT_URL" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"${SCRATCH_DB}\";"
psql "$MAINT_URL" -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"${SCRATCH_DB}\" OWNER sms_migrator;"

# 4. Restore schema + data into scratch database
pg_restore --no-owner --no-acl --exit-on-error --dbname="$SCRATCH_MIGRATOR_URL" "$PLAIN_DUMP"
T_REST_1="$(now_ms)"
echo "[3/6] Restored pg_dump into ${SCRATCH_DB} in $((T_REST_1 - T_REST_0)) ms"

# 5. Re-apply non-owner sms_app grants & immutability revocations stripped by --no-acl
T_RLS_0="$(now_ms)"
psql "$SCRATCH_MIGRATOR_URL" -v ON_ERROR_STOP=1 <<'SQL'
GRANT USAGE ON SCHEMA public TO sms_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sms_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO sms_app;
REVOKE ALL ON TABLE "_prisma_migrations" FROM sms_app;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "audit_logs" FROM sms_app;
REVOKE UPDATE, DELETE ON TABLE "receipts", "credit_notes", "payment_webhook_events" FROM sms_app;
REVOKE DELETE ON TABLE "financial_sequences" FROM sms_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO sms_app;
DO $$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sms_app', fn.sig);
  END LOOP;
END $$;
SQL

# Verify FORCE ROW LEVEL SECURITY + non-owner role invariants
RLS_SUMMARY="$(psql "$SCRATCH_MIGRATOR_URL" -At -F '|' -c "
  SELECT
    count(*) FILTER (WHERE relrowsecurity AND relforcerowsecurity),
    count(*) FILTER (WHERE (NOT relrowsecurity OR NOT relforcerowsecurity) AND relname <> '_prisma_migrations'),
    (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'sms_app')
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'r';
")"
IFS='|' read -r FORCED_COUNT UNFORCED_VIOLATIONS APP_BYPASSRLS <<< "$RLS_SUMMARY"

if [[ "$UNFORCED_VIOLATIONS" != "0" || "$APP_BYPASSRLS" != "f" || "$FORCED_COUNT" -lt 50 ]]; then
  echo "ERROR: Post-restore RLS verification failed (forced=${FORCED_COUNT}, violations=${UNFORCED_VIOLATIONS}, sms_app.rolbypassrls=${APP_BYPASSRLS})" >&2
  exit 1
fi
T_RLS_1="$(now_ms)"
echo "[4/6] Post-restore RLS & grant checks passed (forcedTables=${FORCED_COUNT}, violations=${UNFORCED_VIOLATIONS}, bypassrls=${APP_BYPASSRLS}) in $((T_RLS_1 - T_RLS_0)) ms"

# 6. Post-restore DPDP erasure re-application from external ledger + DB completed DSARs
T_ERASURE_0="$(now_ms)"
ERASURE_ARGS=("--from-db")
if [[ -n "$MANIFEST_PATH" ]]; then
  ERASURE_ARGS+=("--manifest" "$MANIFEST_PATH")
fi
DIRECT_MIGRATION_URL="$SCRATCH_MIGRATOR_URL" DATABASE_URL="$SCRATCH_MIGRATOR_URL" \
  pnpm --filter @sms/api exec tsx prisma/reapply-erasure-manifest.ts "${ERASURE_ARGS[@]}"
T_ERASURE_1="$(now_ms)"
echo "[5/6] Post-restore DPDP erasure re-application completed in $((T_ERASURE_1 - T_ERASURE_0)) ms"

DRILL_T1="$(now_ms)"
TOTAL_MS="$((DRILL_T1 - DRILL_T0))"
echo "[6/6] RESTORE_DRILL_OK scratchDb=${SCRATCH_DB} totalMs=${TOTAL_MS}"
