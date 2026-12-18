# Production Deployment Guide (Phase 4, Item 5)

> [!IMPORTANT]
> **Pre-Deployment Gate Status:** This guide specifies the target hardened deployment architecture and startup invariants. Completion of **independent penetration testing**, **legal review** (DPDP Act 2023 & TRAI SMS DLT), **Docker build verification on CI**, and all open gates in [DEFERRED_CHECKS.md](../DEFERRED_CHECKS.md) (`DC-1..DC-4`) is required before loading real student data or activating live traffic.

---

## 1. Production Docker Images

Two multi-stage Dockerfiles run as non-root `sms` user on digest-pinned `node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e`:

1. **API + BullMQ Worker Image ([docker/api.Dockerfile](../docker/api.Dockerfile)):**
   - Installs build/runtime dependencies (`vips-dev`/`vips`, `libc6-compat`, `openssl`, build tools only in `deps`), builds `@sms/shared`, runs `prisma generate`, compiles `@sms/api`, and copies runtime artifacts into a minimal runner (`NODE_ENV=production`, `USER sms`, port `4000`, `CMD ["node", "apps/api/dist/src/main.js"]`).
   - Run database migrations via a separate one-off migration job using `DIRECT_MIGRATION_URL` (`sms_migrator`) **never** from the runtime API replica:
     ```bash
     pnpm --filter @sms/api exec prisma migrate deploy
     ```
2. **Web UI Image ([docker/web.Dockerfile](../docker/web.Dockerfile)):**
   - Builds `@sms/shared` + Next.js standalone bundle (`output: 'standalone'`) and serves under `USER sms` on port `3000` (`CMD ["node", "apps/web/server.js"]`).
   - Set build/runtime env `NEXT_PUBLIC_API_URL=https://api.school.example/api/v1` and `WEB_ORIGIN=https://portal.school.example` so `apps/web/next.config.ts` emits exact `connect-src` and `Strict-Transport-Security` (`max-age=31536000; includeSubDomains`) headers in production.

> **Verification Note:** Local `docker build` is currently blocked by an upstream `auth.docker.io` x509 proxy cert; CI `docker-verify` in [.github/workflows/ci.yml](../.github/workflows/ci.yml) validates `node:26-alpine` `sharp`, `argon2`, and `@prisma/client` builds (`DC-1`, currently OPEN pending `gh run list`).

---

## 2. Reverse Proxy, TLS Termination & `trust proxy`

Terminate TLS 1.2/1.3 exclusively at a trusted L7 reverse proxy / load balancer (e.g., AWS ALB, Cloudflare + Nginx, or Envoy) forwarding to private VPC targets (`apps/web:3000`, `apps/api:4000`):

- **`app.set('trust proxy', 1)` (`apps/api/src/main.ts`):**
  - The API trusts **exactly 1 proxy hop** (`1`) to resolve `req.ip` from `X-Forwarded-For` for Redis rate limiting and audit IP logging.
  - **Firewall Rule:** Never expose port `4000` or `3000` directly to the public internet (security group / firewall must allow ingress strictly from the reverse proxy CIDR). If you chain two trusted L7 proxies (e.g., CloudFront -> ALB), update `trust proxy` hop count to `2` or configure exact trusted CIDRs so spoofed `X-Forwarded-For` headers cannot bypass rate limits.
- **Required Reverse Proxy Controls (Reference config: [infra/nginx/sms-proxy.conf](../infra/nginx/sms-proxy.conf)):**
  - Redirect all HTTP (`:80`) to HTTPS (`:443`) with TLS 1.2+ and modern cipher suites.
  - Forward `Host`, `X-Real-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto: https`.
  - Enforce request body size caps (`client_max_body_size 10m;`) and strip client-injected `X-Request-Id` or set proxy-generated correlation IDs.
  - Restrict `/metrics`, `/ready`, `/api/v1/health/metrics`, and `/api/v1/health/ready` exclusively to the internal monitoring VPC CIDR (`403 Forbidden` externally), leaving only `/api/v1/health/live` public for external uptime monitors.
  - Set `COOKIE_SECURE=true`, `COOKIE_DOMAIN=.school.example` (if `portal.` and `api.` are sibling subdomains), and `WEB_ORIGIN=https://portal.school.example`.

---

## 3. Secrets Manager (Zero `.env` Files in Production)

Do **not** bake `.env` files into container images or mount static `.env` files on production hosts. Inject every sensitive variable at runtime from a KMS-backed Secrets Manager (AWS Secrets Manager / Parameter Store, GCP Secret Manager, or HashiCorp Vault IAM workload identity):

| Secret / Config Key                                         | Requirement in Production                                                                                |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `JWT_ACCESS_SECRET`                                         | `>= 64` random bytes (minimum schema length `32`), distinct per environment                              |
| `CSRF_SECRET`                                               | `>= 32` random bytes, independent from `JWT_ACCESS_SECRET`                                               |
| `ENCRYPTION_KEYS_JSON` + `ENCRYPTION_ACTIVE_KID`            | KMS-protected JSON map of `kid -> 32-byte base64 AES-256-GCM key` (kept separate from DB backups)        |
| `BLIND_INDEX_HMAC_SECRET`                                   | `>= 32` random bytes for `govIdHmac` / lookup blind indexes                                              |
| `DATABASE_URL`                                              | Non-owner `sms_app` connection string (`NOSUPERUSER NOBYPASSRLS`) with `sslmode=verify-full`             |
| `DIRECT_MIGRATION_URL`                                      | `sms_migrator` credential stored in CI/migration job role only — **absent from API/Worker runtime pods** |
| `REDIS_URL`                                                 | `rediss://:<strong-auth-token>@redis.internal:6379/0` (TLS + ACL password required)                      |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY`                           | IAM role / scoped S3 credential with permissions restricted to private buckets                           |
| `RAZORPAY_MODE` / `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Only enable `live` + `rzp_live_*` after Security + Finance sign-off                                      |
| `RAZORPAY_WEBHOOK_SECRET`                                   | Cryptographically distinct from `RAZORPAY_KEY_SECRET` (validated on boot by `RazorpayService`)           |
| `CAPTCHA_PROVIDER` / `CAPTCHA_SECRET`                       | `turnstile` or `hcaptcha` + provider secret key                                                          |

---

## 4. Managed PostgreSQL 16 (Role Separation, TLS & Pooling)

Provision managed PostgreSQL 16 with encryption at rest (KMS), automated encrypted backups, and `rds.force_ssl = 1` / `sslmode=verify-full`:

1. **Separate Migrator vs. Runtime Roles (`docker/postgres/init.sql`):**
   - `sms_migrator`: Owns `public` schema tables and runs `prisma migrate deploy` out-of-band during deployments.
   - `sms_app`: Runtime role used by `apps/api`:
     ```sql
     CREATE ROLE sms_app LOGIN PASSWORD '<rotated-secret>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
     GRANT USAGE ON SCHEMA public TO sms_app;
     ALTER DEFAULT PRIVILEGES FOR ROLE sms_migrator IN SCHEMA public
       GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sms_app;
     ALTER DEFAULT PRIVILEGES FOR ROLE sms_migrator IN SCHEMA public
       GRANT USAGE, SELECT ON SEQUENCES TO sms_app;
     ```
2. **Verify Non-Bypass & `FORCE ROW LEVEL SECURITY`:**
   - Every table in `public` (except `_prisma_migrations`, which is revoked from `sms_app`) enforces `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` (`test/rls-snapshot.e2e-spec.ts`).
   - All `PrismaService.withRlsContext` transactions use `SELECT set_config(..., true)` (`is_local = true`), verified safe under single-connection pooling (`test/rls-pooling.e2e-spec.ts`) and compatible with PgBouncer transaction pooling.
3. **Never Run Demo Seeding in Production:** `prisma/seed.ts` and `prisma/seed-benchmark.ts` both fail if `NODE_ENV=production`.

---

## 5. Redis 7 with Authentication & TLS

- Require TLS (`rediss://`) and ACL authentication (`requirepass` or Redis 7 ACL users restricting dangerous commands like `FLUSHALL`, `CONFIG`, `EVAL` if unused; note BullMQ requires Lua scripting commands so bind Redis strictly on private subnet ACLs).
- Set `maxmemory-policy noeviction` for the BullMQ / session Redis instance so queued fee reconciliation, notification, and DSAR export jobs or revoked-session keys (`revoked:session:<sid>`) are never silently evicted under memory pressure.

---

## 6. S3 Private Buckets (Zero Public Access)

Configure `S3_BUCKET_DOCUMENTS` (plus dedicated buckets for exports/backups) in AWS S3 or hardened MinIO:

- **Block Public Access:** Enable account- and bucket-level `BlockPublicAcls`, `IgnorePublicAcls`, `BlockPublicPolicy`, and `RestrictPublicBuckets`.
- **Bucket Encryption & Versioning:** Enable SSE-KMS (`aws:kms`) and bucket versioning; attach lifecycle expiration (`7 days`) for temporary DSAR and report export prefixes alongside 300s presigned GET URLs (`ResponseContentDisposition: attachment` enforced by `StorageService`).
- **Bucket Policy:** Deny non-TLS (`aws:SecureTransport: false`) requests and deny `s3:GetObject` / `s3:PutObject` except from the API/Worker IAM principal and short-lived presigned URLs.

---

## 7. Malware Scanning (ClamAV Daemon)

- Run `clamd` (`clamav/clamav`) on a private internal service network (`CLAMAV_HOST=clamav.internal`, `CLAMAV_PORT=3310`) with automated `freshclam` signature updates (`<= 1 hour` cadence).
- `MalwareScannerService` streams uploaded document buffers to `clamd` via TCP `INSTREAM` and **fails closed** (`503 Service Unavailable`) if `CLAMAV_HOST` is missing or `clamd` is unreachable in production (`NODE_ENV=production`).
- Raster images are also re-encoded through `sharp` before storage to strip EXIF, XMP, and embedded thumbnails.

---

## 8. Real CAPTCHA (Turnstile / hCaptcha)

- Set `CAPTCHA_PROVIDER=turnstile` (or `hcaptcha`) and populate `CAPTCHA_SECRET` from Secrets Manager with the site/secret key pair matching your public domain.
- Public admissions enquiry routes verify tokens server-side against Cloudflare Turnstile (`challenges.cloudflare.com/turnstile/v0/siteverify`) or hCaptcha (`api.hcaptcha.com/siteverify`) using `remoteIp`.
- `CAPTCHA_PROVIDER=builtin_hmac` is strictly rejected on boot in production by `ProductionSecurityGuard`.

---

## 9. Production Email (SMTP / SPF / DKIM / DMARC) & SMS (TRAI DLT)

- **DNS & Mail Authentication (See [SECURITY.md §5](../SECURITY.md)):**
  - Configure an authenticated transactional MTA / email provider (e.g., AWS SES, Postmark, or an internal VPC Postfix/SES relay sidecar) with **SPF (`-all`)**, **2048-bit DKIM signing**, and **DMARC (`p=quarantine` -> `p=reject`)**.
  - Set `SMTP_HOST`, `SMTP_PORT`, and `SMTP_FROM` to your domain-aligned production relay (`localhost`, `127.0.0.1`, and `*mailpit*` hosts are blocked on startup in production).
  - **Pre-Go-Live Engineering Blocker (`PRE-LIVE-1` in [DEFERRED_CHECKS.md](../DEFERRED_CHECKS.md)):** `MailTransportService.trySendSmtpMailpit` currently opens an unauthenticated plain TCP SMTP socket, and SMS notifications/OTPs route to Redis `SANDBOX_SMS`. Before go-live, implement authenticated TLS SMTP or provider API + TRAI DLT SMS adapters (`entity_id`, `template_id`), delivery status handling, strict zero phone/body logging, and extend `ProductionSecurityGuard` to refuse sandbox transports.
  - **Dependent Flows:** Admissions parental consent OTP, staff onboarding invites (`POST /auth/accept-invite`), any future password reset flow, notices/absence/fee alerts (`CommunicationsService` / `NotificationsProcessor`), and DSAR export/consent notifications.

---

## 10. Production Startup Guard Checklist (`ProductionSecurityGuard`)

On NestJS module initialization (`OnModuleInit`), [apps/api/src/common/config/production-guard.ts](../apps/api/src/common/config/production-guard.ts) executes `assertProductionSecurityConfig()` when `NODE_ENV=production` and **refuses boot** unless every check below passes:

| Guard Check                                                           | Env Condition Required for Boot                                                                                                                                                   | Failure Behavior                                  |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Schema validation (`validateEnv`)                                     | Valid `DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_SECRET` (`>=32`), `CSRF_SECRET` (`>=32`), `ENCRYPTION_KEYS_JSON`, `BLIND_INDEX_HMAC_SECRET` (`>=16`)                               | Throws `Invalid environment configuration`        |
| Webhook secret isolation (`RazorpayService`)                          | `RAZORPAY_WEBHOOK_SECRET !== RAZORPAY_KEY_SECRET`                                                                                                                                 | Throws startup error                              |
| Real CAPTCHA (`ProductionSecurityGuard`)                              | `CAPTCHA_PROVIDER !== 'builtin_hmac'` (`turnstile` or `hcaptcha`)                                                                                                                 | Refuses startup                                   |
| Malware scanner (`ProductionSecurityGuard` & `MalwareScannerService`) | `CLAMAV_HOST` non-empty (and `clamd` reachable at runtime)                                                                                                                        | Refuses startup (`503` on upload if daemon drops) |
| External mail relay (`ProductionSecurityGuard`)                       | `SMTP_HOST` not `localhost`, `127.0.0.1`, or `*mailpit*`                                                                                                                          | Refuses startup                                   |
| Live Razorpay explicit gate (`ProductionSecurityGuard`)               | `RAZORPAY_MODE !== 'test'` and `RAZORPAY_KEY_ID` does not start with `rzp_test_` (flip **only** after explicit Finance + Security approval; see [SECURITY.md §3](../SECURITY.md)) | Refuses startup                                   |
| Reverse proxy & HTTPS cookies (Ops check)                             | `COOKIE_SECURE=true`, `WEB_ORIGIN=https://...`, `NEXT_PUBLIC_API_URL=https://...`, `NODE_ENV=production`, TLS proxy + firewall enforced                                           | Verified in staging/deploy smoke checklist        |

---

## 11. Argon2id Tuning & Login Rate-Limiting Posture

- **Argon2id Configuration (`apps/api/src/modules/auth/auth.service.ts`):** `ARGON2ID_HASH_OPTIONS` configures `argon2id`, `memoryCost: 65536` (`64 MiB`), `timeCost: 3`, `parallelism: 4`, `hashLength: 32`.
- **Hardware Tuning Mandatory Before Launch:** Benchmark login bursts on target production vCPU/RAM allocations (`max_concurrent_logins * 64 MiB` fits within container RAM limits); **never weaken** parameters below OWASP Password Storage minimums (`>= 19 MiB`, `timeCost >= 2`, `parallelism >= 1`). Scale API pods horizontally for institutional login spikes.
- **Dual Throttling:** Production API pods enforce **per-IP** rate limits (`POST /api/v1/auth/login` & `/mfa/verify` capped at `10/min` via Redis `ThrottlerGuard`) plus **per-account** exponential lockout (`5` failures -> `15m..60m` `ACCOUNT_LOCKED`). The web login UI renders HTTP `429`/`503` busy responses gracefully with localized wait guidance.
