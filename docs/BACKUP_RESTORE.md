# Backup & Restore Procedure

## 1. PostgreSQL Backups (Encrypted)

Run `pg_dump` using the `sms_migrator` (or backup read-replica) role and encrypt immediately:

```bash
pg_dump "$DIRECT_MIGRATION_URL" --format=custom --no-owner --no-acl \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -out "sms_backup_$(date +%Y%m%d_%H%M%S).dump.enc"
```

Store `ENCRYPTION_KEYS_JSON` separately in a KMS/Vault (never inside the same backup bucket as the DB dump).

## 2. Object Storage (MinIO / S3)

Enable bucket versioning and server-side encryption on `sms-documents` and `sms-reports`, and mirror to an off-site encrypted bucket (`mc mirror` or AWS S3 Cross-Region Replication).

## 3. Restore Verification

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -in sms_backup.dump.enc -out sms_restore.dump
pg_restore --clean --if-exists --dbname="$DIRECT_MIGRATION_URL" sms_restore.dump
```

After restoring, re-verify RLS policies (`pg_policies`), non-owner role `sms_app` (`rolbypassrls = false`), and `/api/v1/health/ready`.
