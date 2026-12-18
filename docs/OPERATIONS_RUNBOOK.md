# Operations, Monitoring, Backup & Breach-Response Runbook

> [!IMPORTANT]
> **Assurance & Legal Posture:** Operational scripts (`scripts/ops/backup-db.sh`, `scripts/ops/backup-crypto.mjs`, `scripts/ops/restore-drill.sh`, `apps/api/prisma/reapply-erasure-manifest.ts`, `apps/api/prisma/rotate-encryption-keys.ts`, `apps/api/prisma/rotate-blind-index-hmac.ts`, `apps/api/prisma/export-audit-chain.ts`), audit hash-chain triggers, Prometheus/Pino instrumentation, and external erasure ledger writers are **implemented and tested in development**. Live Prometheus/Alertmanager paging, cloud KMS/Object Lock lifecycle policies, reverse-proxy WAF ingress, staging restore drills, independent penetration testing, and **statutory breach-notification timelines** remain **pending staging/production deployment and formal legal review** ([DEFERRED_CHECKS.md](../DEFERRED_CHECKS.md), [GO_LIVE_CHECKLIST.md](GO_LIVE_CHECKLIST.md)).

---

## 1. Structured Logging, Audit Integrity & Retention Policy

### 1.1 Pino Logging & PII Redaction
Structured JSON logs emit via `nestjs-pino` (`pino@10.4.0`) configured in [pino-config.ts](../apps/api/src/common/logging/pino-config.ts). Every request carries `X-Request-Id`, serializers strip HTTP bodies and auth/cookie headers, and `PINO_REDACT_PATHS` replaces credentials, tokens, OTPs, TOTP secrets, `govId*`, `bankAccount*`, `salary*`, `medicalNotes*`, emails, phones, addresses, and `payload` with `[REDACTED]` (`logging-redaction.spec.ts` `1/1`).

### 1.2 Audit Persistence Failure Policy & Tamper-Evident Hash Chain
- **Fail-Closed Failure Policy ([AuditService.log](../apps/api/src/modules/audit/audit.service.ts)):** All security, RBAC, finance, privacy/DSAR, and bulk-import audit writes execute synchronously inside the blind `INSERT`-only `SYSTEM_AUDIT` RLS context. If an `audit_logs` insert fails:
  1. `MetricsService.incAuditWriteFailure()` increments **`sms_audit_write_failures_total`** (triggering critical alert **`SmsAuditWriteFailure`**).
  2. A critical structured log (`CRITICAL: Audit persistence failed; failing closed`) is emitted.
  3. The error **propagates to fail closed** the enclosing sensitive request so privileged mutations cannot complete un-audited.
- **Cryptographic Hash Chain (`20261217120000_audit_hash_chain`):**
  - A `BEFORE INSERT` trigger (`sms_audit_logs_hash_chain_trigger()`) acquires a transaction advisory lock, assigns monotonic gapless `"chainSeq"`, sets `"prevHash"` from the prior entry, and writes deterministic `SHA-256` `"entryHash"` (`chainSeq|prevHash|id|actorRole|action|resource|resourceId|status|createdAt`).
  - Verified live by [audit-chain.e2e-spec.ts](../apps/api/test/audit-chain.e2e-spec.ts) and unit-tested for tamper detection in [audit.service.spec.ts](../apps/api/src/modules/audit/audit.service.spec.ts).
- **Write-Once Audit Archival Export & Mandatory Separate-System WORM Upload ([export-audit-chain.ts](../apps/api/prisma/export-audit-chain.ts) & [AuditExportProcessor](../apps/api/src/modules/audit/audit-export.processor.ts)):**
  - Every daily scheduled export verifies full continuity from `chainSeq = 1`, writes an exclusive-create (`wx`, `0o600`) JSONL snapshot + `.manifest.json` (`sha256`, `headHash`), and **must upload both artifacts to S3 Object Lock storage (`AUDIT_WORM_S3_URI`) in a separate AWS account / isolated system** so a database or application-host compromise cannot delete or rewrite historical audit evidence.
  - **Staging vs. Production Retention Modes (`AUDIT_WORM_LOCK_MODE`):**
    - **Staging / Non-Prod:** Use **`GOVERNANCE`** mode with short retention (e.g., `AUDIT_WORM_RETENTION_DAYS=7`) so scratch/staging buckets can be recycled cleanly (`AuditExportProcessor` refuses `COMPLIANCE` mode when `NODE_ENV !== 'production'`).
    - **Production:** Use **`COMPLIANCE`** mode **only** after legal counsel approves the statutory retention period (`AUDIT_WORM_RETENTION_DAYS`, default `2555` pending `GOV-1` / `LEGAL_REVIEW_BRIEF.md`).
  - **Separate-Account Write-Only IAM Credentials:** Provision the exporter IAM role in a **separate AWS account** holding strictly write-only S3 Object Lock permissions (`s3:PutObject`, `s3:PutObjectRetention` scoped to the archive prefix) — **no** `s3:DeleteObject`, `s3:DeleteObjectVersion`, `s3:BypassGovernanceRetention`, `s3:GetObject`, or PostgreSQL credentials.
  - Only after both verification and WORM upload succeed does `AuditExportProcessor` advance `sms_audit_last_export_timestamp_seconds`. If verification, local archive creation, **or offsite WORM upload fails**, the job increments `sms_audit_export_failures_total` and keeps `sms_audit_last_export_timestamp_seconds` un-bumped, causing critical Prometheus alert **`SmsAuditExportMissed`** (also firing if `>26h` passes without a successful export + upload) to page Security/Platform immediately.
- **Pseudonymous External Erasure Ledger (`dpdp-erasure-ledger-v2` in [erasure-ledger.ts](../apps/api/src/modules/privacy/erasure-ledger.ts)):** Stores keyed HMAC-SHA256 pseudonyms (`dsarHash`, `subjectUserHash`, `subjectStudentHash`, `recordHash` using `ERASURE_LEDGER_HMAC_SECRET` / `BLIND_INDEX_HMAC_SECRET`) — **zero raw UUIDs or PII** — while `reapply-erasure-manifest.ts` resolves hashes inside an in-memory `SYSTEM_PRIVACY` transaction during restore drills.

### 1.3 Multi-Store Retention & External Erasure Ledger

| Store / Artifact | Retention Target | Storage Location / Isolation | Status |
| --- | --- | --- | --- |
| Application JSON logs | `90–365` days rolling | Central SIEM / CloudWatch (external to app pods; zero PII) | Documented-only (infra config) |
| Immutable `audit_logs` & WORM export | `7` years (`1–2` yr online + WORM cold JSONL) | PostgreSQL `audit_logs` (`UPDATE`/`DELETE`/`TRUNCATE` revoked) + separate S3 WORM bucket | Hash chain & DB immutability tested; S3 WORM deployment-only |
| External DPDP Erasure Ledger | **Permanent / `>= 7` years** (`> DB backup retention`) | **`ERASURE_LEDGER_PATH`** append-only NDJSON (local/EFS WORM) mirrored to separate S3 Object Lock prefix (`sms-privacy-ledger`) **completely outside PostgreSQL backups** | Ledger writer, SHA-256 hash check, and OLD-backup replay tested in `backup-erasure-replay.e2e-spec.ts` |
| Encrypted DB backups (`SMSBAK02` GCM) | `35` days daily + `12` months monthly | Dedicated `sms-backups` S3 Object Lock bucket (separate AWS account/prefix & separate key custody) | Backup/restore tested at 1.8M scale; S3 Object Lock deployment-only |
| Ephemeral DSAR / Report S3 exports | `300s` presigned URL + `7` day S3 purge | `sms-documents` S3 private bucket | URL TTL & single-use tested; S3 lifecycle rule deployment-only |
| Redis caches & revoked sessions | OTP `300s`, consent `1800s`, limits `60–3600s`, refresh `7d` | Redis TLS (`noeviction`) | Tested in integration/E2E |

---

## 2. Health Probes, Internal Network Proxy, Metrics & Alert Routing

### 2.1 Endpoints & Reverse Proxy Network Isolation (`infra/nginx/sms-proxy.conf`)
- **Public Uptime Probe (`GET /api/v1/health/live`):** Safe lightweight liveness check (`{ status: 'ok' }`), exposed externally for multi-region synthetic monitors (pinging `/api/v1/health/live` + `/en/login` every `60s` with `<3s` threshold).
- **Internal Monitoring Only (`/health`, `/ready`, `/metrics`, `/api/v1/health/ready`, `/api/v1/health/metrics`):**
  - Documented Nginx enforcement in [infra/nginx/sms-proxy.conf](../infra/nginx/sms-proxy.conf) (`location ~ ^/(metrics|ready|api/v1/health/(metrics|ready))$`) returns **HTTP `403`** unless `$is_internal_monitoring = 1` (private VPC / Prometheus CIDR only).
- **Zero-PII Metric Labels Invariant (`MetricsService.sanitizeMetricRoute`):** Unmatched 404 probes collapse to `/_unmatched`, query strings are stripped, and UUIDs/emails/phone numbers are replaced with `:uuid`/`:redacted_email`/`:id`. Verified by automated label-hygiene assertions in [metrics.service.spec.ts](../apps/api/src/common/metrics/metrics.service.spec.ts).

### 2.2 Prometheus Alerts & Alertmanager Routing
- Rules: [infra/alerts/prometheus-alerts.yml](../infra/alerts/prometheus-alerts.yml) (`SmsFailedLoginSpike`, `SmsRazorpayWebhookFailures`, `SmsReconciliationExceptionsOpen`, `SmsBullMqQueueBacklog`, `SmsHttp5xxErrorRateHigh`, `SmsAuditWriteFailure`, `SmsAuditExportMissed`, `SmsPostgresConnectionSaturation`).
- Routing ([infra/alerts/alertmanager.yml](../infra/alerts/alertmanager.yml)):
  - `severity="critical"` -> **PagerDuty** (24×7 immediate page) + **On-Call Email** (`OPS_ONCALL_EMAIL`) + `#sms-ops-alerts`
  - `team="finance"` -> **Slack `#sms-finance-alerts`** + **Finance Controller Email** (`FINANCE_CONTROLLER_EMAIL`)
  - `severity="warning"` -> **Slack `#sms-ops-alerts`**

---

## 3. Encrypted Backups (`AES-256-GCM`), Dedicated `sms_backup` Role & RTO/RPO

### 3.1 Dedicated Backup Role (`BYPASSRLS`) Governance
Logical `pg_dump` across tables protected by PostgreSQL `FORCE ROW LEVEL SECURITY` cannot run as `sms_app` (`NOBYPASSRLS`) or `sms_migrator` (`NOBYPASSRLS`). Provision a dedicated read-only role strictly for backups:
- **SQL Role Privilege Scope:** `CREATE ROLE sms_backup LOGIN PASSWORD '<vault-rotated>' NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;` with `GRANT USAGE ON SCHEMA public TO sms_backup; GRANT SELECT ON ALL TABLES IN SCHEMA public TO sms_backup; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO sms_backup;` (**never** `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE` or DDL).
- **Network Restriction:** `pg_hba.conf` & DB Security Group restrict `sms_backup` logins exclusively to the dedicated backup-runner subnet (`hostssl ... sms_backup <backup-runner-cidr> scram-sha-256`); web/API worker subnets cannot authenticate as `sms_backup`.
- **Secrets Manager & 90-Day Rotation:** Store `BACKUP_DATABASE_URL` in a separate IAM-scoped secret (`sms/prod/db-backup-role`), absent from API/Web task definitions, rotated automatically every `90` days.
- **Usage Alerts:** Monitor PostgreSQL connection logs / `pgAudit` for any `sms_backup` authentication outside the scheduled UTC backup window or from non-backup IP addresses (`severity: critical` PagerDuty alert).

### 3.2 Authenticated Backup Cipher (`SMSBAK02`) & Separate Key Custody / Escrow
- [`scripts/ops/backup-db.sh`](../scripts/ops/backup-db.sh) pipes `pg_dump --format=custom --no-owner --no-acl` into [`scripts/ops/backup-crypto.mjs`](../scripts/ops/backup-crypto.mjs), applying streaming **authenticated `AES-256-GCM`** (`PBKDF2-HMAC-SHA256`, `600,000` iterations, random `16B` salt, `12B` IV, authenticated header AAD, and trailing `16B` GCM auth tag; verified to reject 1-byte tampering in `backup-erasure-replay.e2e-spec.ts`). Managed cloud KMS envelope encryption or `age` public-key recipients can substitute seamlessly at the archive encryption boundary.
- **Strict Separation & Dual-Custody Escrow:**
  - `BACKUP_ENCRYPTION_KEY` (protects DB dumps in `sms-backups`) and `ENCRYPTION_KEYS_JSON` (protects 8 DB column ciphertexts) **must reside in separate KMS keys/vault secrets** with independent IAM policies — possession of the DB backup dump alone cannot decrypt DB columns or vice versa.
  - Keep a split-custody / M-of-N hardware-vault or sealed paper escrow copy of `BACKUP_ENCRYPTION_KEY` and retired `ENCRYPTION_KEYS_JSON` keys offline outside the cloud account hosting `sms-backups`.

### 3.3 Recorded Local Restore Drills & RTO / RPO Targets
- **Recovery Objectives:**
  - **RPO Target:** `<= 5 minutes` (via managed PostgreSQL continuous WAL archiving / PITR + external real-time `ERASURE_LEDGER_PATH`), or `<= 24 hours` for standalone daily encrypted logical backups (`backup-db.sh`).
  - **RTO Target:** `<= 15 minutes` (database restore + `FORCE RLS` re-grant/verify + external erasure ledger replay + API readiness validation).
- **Recorded 1.8M-Row Scale Restore Drill (2026-12-17, Local MacBook Air against `sms_bench` `819 MB`, `2,000` students, `1,800,000` attendance rows, `10,000` invoices, `4,103` users):**
  - Encrypted `AES-256-GCM` `pg_dump` (`95,733,752` bytes): **`6,509 ms`**
  - SHA-256 check + authenticated `AES-256-GCM` decryption (`scripts/ops/restore-drill.sh`): **`319 ms`**
  - Full `pg_restore` into scratch DB `sms_bench_restore_drill`: **`34,254 ms`** (`~34.3s`)
  - Post-restore `sms_app` grants/revokes & `FORCE RLS` audit (`forcedTables=55`, `violations=0`, `sms_app.rolbypassrls=f`): **`278 ms`**
  - External DPDP erasure manifest replay (`reapply-erasure-manifest.ts` + `POST_RESTORE_ERASURE_REAPPLIED`): **`935 ms`**
  - **Total Measured Recovery Time (`RESTORE_DRILL_OK`):** **`36,238 ms` (`36.2 seconds`)** — well inside the `<= 15 minute` RTO budget.
- **Automated Old-Backup Erasure Replay Test ([backup-erasure-replay.e2e-spec.ts](../apps/api/test/backup-erasure-replay.e2e-spec.ts)):** Restored an **older** $T_0$ encrypted backup, proved 1-byte ciphertext tampering fails GCM authentication, and proved replaying an external NDJSON erasure ledger entry created at $T_1 > T_0$ anonymizes the erased student/user cleanly.

---

## 4. Comprehensive Secret & Key Rotation Runbook

### 4.1 Field-Encryption Keys (`ENCRYPTION_KEYS_JSON` / `ENCRYPTION_ACTIVE_KID`) — Tested
Covers all **8** `AES-256-GCM` columns (`users.totpSecretEncrypted`, `staff_profiles.{govIdEncrypted,bankAccountEncrypted,salaryEncrypted}`, `students.{govIdEncrypted,medicalNotesEncrypted}`, `guardians.govIdEncrypted`, `admission_applications.govIdEncrypted`) via [`rotate-encryption-keys.ts`](../apps/api/prisma/rotate-encryption-keys.ts):
1. Generate `openssl rand -base64 32` for `k2` in Vault/Secrets Manager.
2. Deploy `ENCRYPTION_KEYS_JSON={"k1":"...","k2":"..."}` and `ENCRYPTION_ACTIVE_KID=k2` so new writes use `k2` while reads decrypt both.
3. Run dry-run (`tsx prisma/rotate-encryption-keys.ts --from-kid k1 --batch-size 200 --dry-run`), then live (`tsx prisma/rotate-encryption-keys.ts --from-kid k1 --batch-size 200`).
4. **Safe Key Retirement Checklist:** Re-run `--dry-run` (must report `totalRotated: 0`), verify runtime decryption samples, wait `35` days (or keep `k1` solely inside offline historical escrow for restoring pre-rotation archives), then strip `k1` from `ENCRYPTION_KEYS_JSON` in runtime Secrets Manager.

### 4.2 Blind-Index HMAC Key (`BLIND_INDEX_HMAC_SECRET`) — Implemented Script
Because `students.govIdHmac` and `admission_applications.govIdHmac` are deterministic HMAC-SHA256 digests used for deduplication:
1. Ensure `ENCRYPTION_KEYS_JSON` holds active decryption keys for all rows.
2. Set `BLIND_INDEX_HMAC_SECRET` to the new secret and execute dry-run then live recomputation:
   ```bash
   pnpm --filter @sms/api exec tsx prisma/rotate-blind-index-hmac.ts --dry-run
   pnpm --filter @sms/api exec tsx prisma/rotate-blind-index-hmac.ts
   ```
3. Immediately roll API pods onto the updated `BLIND_INDEX_HMAC_SECRET` so incoming admission deduplication matches updated digests.

### 4.3 JWT Signing, CSRF & Session Secrets (`JWT_ACCESS_SECRET`, `CSRF_SECRET`)
- **Planned Scheduled Rotation (every `90`–`180` days):** Rotate `JWT_ACCESS_SECRET` & `CSRF_SECRET` during a brief maintenance window (`<= 15m` access TTL) and clear active cookies (`REFRESH_TOKEN` invalidated via `UPDATE user_sessions SET "revokedAt" = NOW()` or forced re-login), alerting users cleanly via login redirect (`401`).
- **Emergency Compromise Rotation (Zero-Grace):** Immediately replace `JWT_ACCESS_SECRET`, `CSRF_SECRET`, clear Redis `revoked:session:*` / active rate-limit anomalies, revoke all rows in `user_sessions`, and force immediate re-authentication (including TOTP MFA for privileged roles).

### 4.4 Razorpay API & Webhook Secrets (`RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`)
- Never share the same secret (`RazorpayService` enforces `RAZORPAY_WEBHOOK_SECRET !== RAZORPAY_KEY_SECRET` at boot).
- **Zero-Downtime Cutover:** During low payment volume, pause new order creation briefly, generate a new Webhook Secret in the Razorpay Dashboard, update Secrets Manager (`RAZORPAY_WEBHOOK_SECRET` and/or `RAZORPAY_KEY_SECRET`), roll API pods, verify with Razorpay webhook test event, and run `FeesReconciliationService` to catch any webhook retries delivered during the `<30s` rollout window.

### 4.5 Backup Master Key (`BACKUP_ENCRYPTION_KEY`) & `sms_backup` DB Credential
- **On Schedule (`180` days or staff offboarding):** Generate new passphrase in Secrets Manager (`sms/prod/backup-key`), start all new nightly `backup-db.sh` archives under the new key (tagging `.meta.json`), retain old key in offline escrow strictly until all pre-rotation backups age out (`35` days) or decrypt & re-encrypt retained monthly snapshots (`backup-crypto.mjs`), then permanently destroy expired keys.
- Rotate `sms_backup` DB password every `90` days via automated Secrets Manager rotation lambda.

---

## 5. Incident & Breach-Response Runbook

### 5.1 Severity Levels & Roles
- **SEV-1 (Critical):** PII exfiltration, unauthorized privilege escalation, compromised encryption/signing/Razorpay secret, or `audit_logs` hash-chain break (`SmsAuditWriteFailure` / `export-audit-chain.ts`).
- **SEV-2 (High):** Sustained 5xx spike, credential stuffing triggering `SmsFailedLoginSpike`, BullMQ backlog, or unresolved `reconciliation_exceptions`.

### 5.2 Containment (`0–60m`), Investigation (`1–6h`) & Recovery
1. **Contain:** Rotate compromised JWT/CSRF/Razorpay secrets, revoke `user_sessions`, lock compromised user accounts, pause affected BullMQ queues.
2. **Preserve:** Run `export-audit-chain.ts` to produce a verified, tamper-evident JSONL snapshot + SHA-256 manifest, capture Pino JSON logs (`req.id`), and inspect PostgreSQL/nginx access logs.
3. **Notify Regulatory Authorities & Affected Data Principals:** *(Pre-go-live legal counsel approval required below.)*
   - **CERT-In:** `[LEGAL REVIEW PLACEHOLDER: Statutory CERT-In cyber incident reporting window under Directions dated 28 April 2022 — counsel to confirm exact incident classification, timeline, and reporting mailbox prior to go-live.]`
   - **Data Protection Board of India (DPB):** `[LEGAL REVIEW PLACEHOLDER: Statutory DPDP Act 2023 personal-data breach notification format, threshold, and SLA — insert counsel-approved timeline and DPO submission flow.]`
   - **Affected Data Principals (Parents/Guardians/Staff):** `[LEGAL REVIEW PLACEHOLDER: Bilingual English/Hindi breach notice SLA, Grievance Officer contact details, affected data categories, and protective remediation steps.]`
4. **Recover:** Remediate defect, run `restore-drill.sh` + `reapply-erasure-manifest.ts` if restoring data, add regression tests, and require Principal + Security Lead + DPO closure sign-off.

---

## 6. Verification Matrix (Tested Locally vs. Documented-Only / CI-Only)

| Control / Capability | Verified Locally (Evidence) | Documented-Only / CI-Only / Pending |
| --- | --- | --- |
| Pino PII redaction & `MetricsService` zero-PII/ID labels | `logging-redaction.spec.ts`, `metrics.service.spec.ts` | Cloud SIEM log shipping (`90–365d` retention) |
| Audit export verification + WORM upload (`AUDIT_WORM_S3_URI`) & alert (`SmsAuditExportMissed`) | `audit.service.spec.ts` (including offsite upload failure counter/timestamp test) | Separate-account S3 bucket Object Lock (`COMPLIANCE` mode) & cron run in staging |
| Internal-only `/metrics` & `/ready` + alert routing + uptime monitors | `vertical-slice.e2e-spec.ts` (`/ready`, `/metrics`) | Live Nginx (`infra/nginx/sms-proxy.conf`), Alertmanager (`infra/alerts/alertmanager.yml`), external pings |
| External append-only erasure ledger + `AES-256-GCM` old-backup replay | `backup-erasure-replay.e2e-spec.ts` (`SMSBAK02` GCM tamper test + OLD `T0` restore + external NDJSON replay) | Offsite S3 WORM mirror of erasure ledger & nightly cloud cron |
| `1.8M`-row encrypted backup + timed restore drill (`819 MB` `sms_bench`) | Executed live: `6,509 ms` backup, `36,238 ms` full restore + RLS + erasure replay | Staging cluster drill (`GL-5`) |
| Key rotation (`k1 -> k2`) + blind-index HMAC recompute | `key-rotation.spec.ts`, `key-rotation.e2e-spec.ts`, `rotate-blind-index-hmac.ts` | Production 90/180-day Secrets Manager schedule |
| Pilot CSV bulk import (password+TOTP auth, `--dry-run`, error JSON `0o600`, `sourceCsvSha256` audit, `--rollback`) | `bulk-import.e2e-spec.ts`, `rls-context.guardrail.spec.ts` | Stage 1–3 rollout (`GO_LIVE_CHECKLIST.md §1`: encrypted volume / `age` key-deletion SOP, noting SSD/APFS limits) |
| Breach notification deadlines | Runbook structure & contacts table | `[LEGAL REVIEW PLACEHOLDER]` statutory SLAs (`GOV-1`) |
