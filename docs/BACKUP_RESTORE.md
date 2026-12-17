# Backup & Restore Procedure

See [OPERATIONS_RUNBOOK.md §3](OPERATIONS_RUNBOOK.md#3-encrypted-backups-aes-256-gcm-dedicated-sms_backup-role--rtorpo) for the complete `sms_backup` least-privilege/network spec, dual-custody key separation, recorded `1.8M`-row drill (`36.2s`), RTO/RPO targets, and DPDP erasure ledger replay SOP.

## 1. PostgreSQL Backups (Authenticated `AES-256-GCM`)

> [!NOTE]
> Logical `pg_dump` across tables with **`FORCE ROW LEVEL SECURITY`** requires a dedicated read-only **`sms_backup`** role (`NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS`, `SELECT`-only, subnet-restricted via `pg_hba.conf`, rotated every `90` days via Secrets Manager, with anomalous-usage alerts) or encrypted volume/RDS snapshots. `sms_app` (`NOBYPASSRLS`) and `sms_migrator` never hold `BYPASSRLS`.

```bash
BACKUP_ENCRYPTION_KEY="$(vault read -field=key secret/sms/prod/backup-key)" \
BACKUP_DATABASE_URL="postgresql://sms_backup:...@db.internal:5432/sms_prod" \
  ./scripts/ops/backup-db.sh /var/backups/sms
```

This writes `<file>.dump.enc` (streaming authenticated **`AES-256-GCM`** `SMSBAK02` format via [`backup-crypto.mjs`](../scripts/ops/backup-crypto.mjs) with PBKDF2-SHA256 `600,000` iterations + `16B` GCM tag), `.sha256`, and `.meta.json`. Keep `BACKUP_ENCRYPTION_KEY` in separate Secrets Manager + offline escrow custody from `ENCRYPTION_KEYS_JSON`.

## 2. External Erasure Ledger & Object Storage

- **External Append-Only DPDP Erasure Ledger (`ERASURE_LEDGER_PATH`):** Every completed DSAR erasure appends a SHA-256-verified NDJSON record outside the PostgreSQL data directory and database backup chain (mirrored to an S3 Object Lock WORM prefix with retention exceeding DB backup retention).
- **S3 Document/Export Buckets (`sms-documents`):** Versioning + SSE-KMS + `7`-day temporary export lifecycle expiry.

## 3. Timed Restore Drill & External Erasure Replay

```bash
BACKUP_ENCRYPTION_KEY="..." \
DIRECT_ADMIN_URL="postgresql://sms_migrator:...@postgres-staging:5432/postgres" \
  ./scripts/ops/restore-drill.sh /var/backups/sms/sms_backup_latest.dump.enc sms_restore_drill /var/lib/sms/external-ledger/erasure-ledger.ndjson
```

`restore-drill.sh` verifies `.sha256`, decrypts & authenticates the `AES-256-GCM` archive, runs `pg_restore` into `sms_restore_drill`, re-applies `sms_app` grants/revocations, asserts all `55` `FORCE ROW LEVEL SECURITY` tables (`sms_app.rolbypassrls = false`), and runs `reapply-erasure-manifest.ts` against the external erasure ledger + DB DSARs.
