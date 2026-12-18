# Staging Deployment, Smoke Verification, Restore Drill & Load-Test Runbook

> [!CAUTION]
> **Synthetic Data Only:** Staging databases, Redis caches, S3 buckets, and mail/SMS sandboxes must contain **synthetic data only** (`apps/api/prisma/seed.ts` or `apps/api/prisma/seed-benchmark.ts`). Never restore production dumps or import real student/guardian PII into staging.

---

## 1. Staging Topology & Secrets Preparation

1. **Dedicated Infrastructure (Isolated from Production):**
   - Separate PostgreSQL 16 instance/cluster with two non-superuser runtime/migration roles (`sms_app` with `NOBYPASSRLS`, `sms_migrator` owning tables with `NOBYPASSRLS`) and a restricted read-only `sms_backup` role (`BYPASSRLS`, `SELECT`-only, backup-runner subnet only).
   - Dedicated Redis 7 (`noeviction`), MinIO/S3 staging bucket, ClamAV daemon (`CLAMAV_HOST`), Mailpit/staging relay, and dedicated staging secrets in Secrets Manager (`JWT_ACCESS_SECRET`, `CSRF_SECRET`, `ENCRYPTION_KEYS_JSON`, `BLIND_INDEX_HMAC_SECRET`, `BACKUP_ENCRYPTION_KEY`, `RAZORPAY_MODE=test` / `rzp_test_*`, `COMM_WEBHOOK_SECRETS_JSON`).
2. **Reverse Proxy & TLS:**
   - Apply [infra/nginx/sms-proxy.conf](../infra/nginx/sms-proxy.conf) so `/metrics`, `/ready`, `/api/v1/health/metrics`, and `/api/v1/health/ready` return **`403`** externally and only allow the internal Prometheus VPC CIDR.

---

## 2. Deploy Built Images & Run `docker-verify` Equivalent Smoke Suite

Build the multi-stage images ([docker/api.Dockerfile](../docker/api.Dockerfile), [docker/web.Dockerfile](../docker/web.Dockerfile)) from an immutable Git commit SHA and verify cold boot against Postgres 16 + Redis 7 cleanly:

```bash
# 1. Build immutable images (matching .github/workflows/ci.yml docker-verify)
docker build -f docker/api.Dockerfile -t sms-api:staging .
docker build -f docker/web.Dockerfile -t sms-web:staging .

# 2. Apply Prisma migrations as sms_migrator (never runtime sms_app)
docker run --rm --network sms-staging \
  -e DIRECT_MIGRATION_URL="${STAGING_DIRECT_MIGRATION_URL}" \
  sms-api:staging pnpm --filter @sms/api exec prisma migrate deploy

# 3. Verify native addons inside the container match node:26-alpine MUSL ABI
docker run --rm sms-api:staging node -e "require('sharp'); require('argon2'); require('@prisma/client'); console.log('NATIVE_OK')"

# 4. Seed synthetic staging dataset ONLY (never prod data)
docker run --rm --network sms-staging \
  -e DATABASE_URL="${STAGING_DATABASE_URL}" \
  -e DIRECT_MIGRATION_URL="${STAGING_DIRECT_MIGRATION_URL}" \
  sms-api:staging pnpm --filter @sms/api exec tsx prisma/seed.ts
```

5. **Live Container Smoke Check (Matching CI `docker-verify`):**
   - Start `sms-api:staging` (`NODE_ENV=production` or staging-hardened env with `ProductionSecurityGuard` active) and `sms-web:staging`.
   - From **external ingress**, confirm:
     - `GET /api/v1/health/live` -> `200 OK`
     - `GET /api/v1/health/ready` and `GET /api/v1/health/metrics` -> **`403 Forbidden`**
     - `GET /en/login` -> `200 OK` with expected CSP / `HSTS` / `X-Content-Type-Options` / `X-Frame-Options` headers.
   - From **internal VPC monitoring network**, confirm:
     - `GET /api/v1/health/ready` -> `200 OK` (`database: up`, `redis: up`)
     - Authenticated flow (`GET /api/v1/auth/csrf` -> `POST /api/v1/auth/login` -> `GET /api/v1/auth/me`) returns `200 OK` with HTTPOnly cookies.
   - Verify audit hash chain continuity (`pnpm --filter @sms/api exec tsx prisma/export-audit-chain.ts`) and verify upload to staging WORM bucket (`AUDIT_WORM_S3_URI`, configured strictly with `AUDIT_WORM_LOCK_MODE=GOVERNANCE` and short retention such as `AUDIT_WORM_RETENTION_DAYS=7` using dedicated separate-account **write-only** `s3:PutObject`/`s3:PutObjectRetention` IAM credentials — reserve `COMPLIANCE` mode strictly for `NODE_ENV=production` after `GOV-1` legal approval).

---

## 3. Staging Encrypted Restore Drill (`GL-5` Sign-Off Gate)

1. Seed synthetic scale data into an isolated staging benchmark schema (`sms_bench`, `2,000` students / `~1.8M` attendance rows) via `pnpm --filter @sms/api exec tsx prisma/seed-benchmark.ts` (never against `sms_staging` transactional tables unless practicing scratch restore).
2. Capture an authenticated `AES-256-GCM` (`SMSBAK02`) encrypted backup using `sms_backup`:
   ```bash
   BACKUP_DATABASE_URL="${STAGING_BACKUP_DATABASE_URL}" \
   BACKUP_ENCRYPTION_KEY="${STAGING_BACKUP_ENCRYPTION_KEY}" \
   bash scripts/ops/backup-db.sh /var/backups/sms-staging/drill.dump.enc
   ```
3. Simulate a DSAR erasure recorded **after** backup timestamp $T_0$ in the external append-only ledger (`ERASURE_LEDGER_PATH`).
4. Run the full automated restore drill against a scratch staging database (`sms_staging_restore_drill`):
   ```bash
   ADMIN_DATABASE_URL="${STAGING_DIRECT_MIGRATION_URL}" \
   BACKUP_ENCRYPTION_KEY="${STAGING_BACKUP_ENCRYPTION_KEY}" \
   ERASURE_LEDGER_PATH="${STAGING_ERASURE_LEDGER_PATH}" \
   RESTORE_TARGET_DB="sms_staging_restore_drill" \
   bash scripts/ops/restore-drill.sh /var/backups/sms-staging/drill.dump.enc
   ```
5. **Pass Criteria (`GL-5`):**
   - Exits cleanly with `RESTORE_DRILL_OK` within **`<= 15 minutes` RTO**.
   - Confirms `sms_app.rolbypassrls = f`, `0` tables missing `FORCE ROW LEVEL SECURITY`, external erasure ledger re-applied cleanly, and `audit_logs` hash chain passes `export-audit-chain.ts`.

---

## 4. Staging Load & Pooling Verification

Execute the 5 realistic peak load scenarios against staging hardware (`NODE_ENV=production`-like replica sizing + `sms_app` RLS active) using synthetic accounts only:

```bash
DATABASE_URL="${STAGING_BENCH_APP_URL}?connection_limit=20" \
API_BASE_URL="https://staging-api.internal.example/api/v1" \
pnpm --filter @sms/api exec tsx prisma/run-load-benchmarks.ts
```

Compare staging `p50` / `p95` / `p99`, `0.00%` 5xx error rates, CPU utilization under Argon2id login bursts, and PgBouncer transaction-pool wait times against [PERFORMANCE_BENCHMARKS.md](PERFORMANCE_BENCHMARKS.md) before approving capacity scaling for production.
