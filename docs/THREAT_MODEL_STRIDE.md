# STRIDE Threat Model — School Management System (SMS)

## 1. System Trust Boundaries & Assets

```mermaid
flowchart LR
    Internet["Untrusted Internet / Browser / Webhook Sender"]
    Proxy["Reverse Proxy (TLS Termination, trust proxy = 1)"]
    Web["Next.js Web App (apps/web)"]
    Api["NestJS API + BullMQ Workers (apps/api)"]
    Pg["PostgreSQL 16 (sms_app NOBYPASSRLS + FORCE RLS)"]
    Redis["Redis 7 (Sessions, Lockout, Throttler, Queues)"]
    S3["Private S3 / MinIO Bucket (sms-documents)"]
    Av["ClamAV clamd (TCP 3310)"]
    Ext["External Providers (Razorpay, SMTP/DLT SMS, CAPTCHA)"]

    Internet -->|"TB-1: HTTPS / CORS / Origin"| Proxy
    Proxy --> Web
    Proxy -->|"TB-2: Cookies + CSRF + JWT + Rate Limit"| Api
    Api -->|"TB-3: SET LOCAL app.* + FORCE RLS"| Pg
    Api --> Redis
    Api -->|"TB-4: Presigned Put/Get + Metadata Strip"| S3
    Api -->|"TB-5: Fail-Closed TCP Scan"| Av
    Api -->|"TB-6: HMAC Webhook / Server-Computed Orders"| Ext
```

### Critical Assets & Data Classification
| Asset ID | Asset | Sensitivity | Storage / Protection |
| --- | --- | --- | --- |
| `A-1` | Authentication credentials, JWT/Refresh tokens, TOTP secrets | Critical | Argon2id password hashes (`User.passwordHash`), SHA-256 refresh token hashes (`UserSession`), AES-256-GCM encrypted TOTP (`User.totpSecretEncrypted`), `httpOnly`/`SameSite` cookies |
| `A-2` | Minor student & guardian PII (Govt IDs, full medical notes, home address) | Critical (DPDP Sec. 9) | AES-256-GCM (`v1:<kid>:<iv>:<tag>:<ciphertext>`) + keyed HMAC blind index (`CryptoService`), separated `students_sensitive` / `Student.healthAlert` split |
| `A-3` | Staff HR, bank account, and monthly salary PII | High | AES-256-GCM (`bankAccountEncrypted`, `govIdEncrypted`), audited read path (`staff:read` + explicit sensitive route) |
| `A-4` | Fee ledger (`invoices`, `payments`, gapless `receipts`, `credit_notes`) | High (Statutory) | Append-only DB revocations on `receipts`/`credit_notes`, gapless transactional sequences, Maker-Checker approval for adjustments > `MAKER_CHECKER_THRESHOLD_INR` |
| `A-5` | Immutable security & compliance `audit_logs` | High | `REVOKE UPDATE, DELETE` at PostgreSQL privilege level for `sms_app` |
| `A-6` | Uploaded student/applicant documents & DSAR/Report exports | High | Private S3 bucket (`sms-documents`), magic-byte checks, `sharp` re-encoding / PDF metadata scrubbing, attachment-only expiring presigned URLs |

---

## 2. STRIDE Threat Analysis by Category

### S — Spoofing Identity
| Threat ID | Threat Scenario | Existing Mitigations | Code / Test Evidence | Residual Risk / Phase 4 Gate |
| --- | --- | --- | --- | --- |
| `STRIDE-S1` | Credential stuffing / brute-force password guessing | Redis `lockout:email:<email>` + DB `failedLoginCount` exponential lockout (`15m * 2^k`, capped at `4x`); Argon2id password hashing; Redis-backed `ThrottlerGuard`. | [auth.service.ts](../apps/api/src/modules/auth/auth.service.ts), [app.module.ts](../apps/api/src/app.module.ts) | Configure WAF / reverse-proxy IP reputation blocking in deployment (Item 5). |
| `STRIDE-S2` | Compromised privileged account (`SUPER_ADMIN`, `PRINCIPAL`, `ACCOUNTANT`) without second factor | Mandatory TOTP MFA (`role.mfaRequired`) enforced in `AuthService.login` (`MFA_ENROLLMENT_REQUIRED` / `MFA_REQUIRED`) and `JwtAuthGuard`; single-use Argon2id backup codes. | [jwt-auth.guard.ts](../apps/api/src/common/guards/jwt-auth.guard.ts), [auth.service.spec.ts](../apps/api/src/modules/auth/auth.service.spec.ts) | Verify all privileged flows end-to-end in Playwright (Item 3). |
| `STRIDE-S3` | Stolen or forged JWT / replayed refresh token after logout or staff offboarding | Short-lived HS256 JWT (`JWT_ACCESS_TTL_SECONDS`, default `900s`) validated with `iss`/`aud`/`HS256`; Redis `revoked:session:<sid>` revocation check on every request; refresh rotation with `familyId` reuse revocation. | [jwt-auth.guard.ts](../apps/api/src/common/guards/jwt-auth.guard.ts), [auth.service.ts](../apps/api/src/modules/auth/auth.service.ts) | Verify session revocation under Redis failover in DR runbooks (Item 6). |
| `STRIDE-S4` | Fake Razorpay payment webhooks spoofing payment settlement | Separate `RAZORPAY_WEBHOOK_SECRET` enforced distinct from `RAZORPAY_KEY_SECRET`; raw-body `HMAC-SHA256` checked via `timingSafeEqual`; unauthorized failures return `401` and log `RAZORPAY_WEBHOOK_INVALID_SIGNATURE`. | [razorpay.service.ts](../apps/api/src/modules/fees/razorpay.service.ts), [fees.service.ts](../apps/api/src/modules/fees/fees.service.ts), [fees.e2e-spec.ts](../apps/api/test/fees.e2e-spec.ts) | Production guard blocks `rzp_test_` / `RAZORPAY_MODE=test` ([production-guard.ts](../apps/api/src/common/config/production-guard.ts)). |
| `STRIDE-S5` | Client spoofing internal `app.user_id` or `app.role_codes` RLS contexts via HTTP headers | `JwtAuthGuard` derives `roleCodes` strictly from active DB roles inside a transaction; static AST test fails CI if `app.role_codes` / `SYSTEM_*` appears outside `PrismaService`, `JwtAuthGuard`, and 4 allowlisted repositories. | [rls-context.guardrail.spec.ts](../apps/api/src/common/prisma/rls-context.guardrail.spec.ts), [prisma.service.ts](../apps/api/src/common/prisma/prisma.service.ts) | Evaluated dedicated DB roles trade-off in [ARCHITECTURE.md](../ARCHITECTURE.md). |

### T — Tampering with Data
| Threat ID | Threat Scenario | Existing Mitigations | Code / Test Evidence | Residual Risk / Phase 4 Gate |
| --- | --- | --- | --- | --- |
| `STRIDE-T1` | Cross-Site Request Forgery modifying grades, fees, roles, or privacy settings | Global `CsrfGuard` validates strict `Origin`/`Referer` match against `WEB_ORIGIN` plus HMAC-signed `sms_csrf` cookie matched against `X-CSRF-Token` via `timingSafeEqual` on all unsafe HTTP methods (`@SkipCsrf` reserved strictly for HMAC webhooks & public CAPTCHA/OTP flows). | [csrf.guard.ts](../apps/api/src/common/guards/csrf.guard.ts), [guards.spec.ts](../apps/api/src/common/guards/guards.spec.ts) | Ensure HTTPS/TLS & `COOKIE_SECURE=true` in production deployment (Item 5). |
| `STRIDE-T2` | Tampering with fee order totals, double-crediting webhooks, or retroactive receipt modification | Server computes invoice balance; `razorpayPaymentId` and webhook event IDs enforce DB uniqueness in one transaction; mismatched captured amounts record `ReconciliationException`; `receipts`/`credit_notes` revoke `UPDATE`/`DELETE` and use gapless transactional sequences; waivers > threshold require Maker-Checker approval. | [fees.service.ts](../apps/api/src/modules/fees/fees.service.ts), [fees.e2e-spec.ts](../apps/api/test/fees.e2e-spec.ts) | Accountant queue review drill in UAT/pilot (Item 7). |
| `STRIDE-T3` | Malicious file uploads (polyglot scripts, SVG XSS, EXIF/XMP tracking, malware) | Strict MIME allowlist, magic-byte validation, ClamAV TCP scan (`MalwareScannerService` failing closed in production when `CLAMAV_HOST` unreachable/unset), `stripUploadMetadata` via `sharp` pixel re-encoding (images) & PDF `/Info`/XMP scrubbing, randomized S3 keys, attachment-only downloads. | [malware-scanner.service.ts](../apps/api/src/common/security/malware-scanner.service.ts), [metadata-stripper.ts](../apps/api/src/common/security/metadata-stripper.ts), [storage.service.ts](../apps/api/src/common/storage/storage.service.ts) | Deploy private ClamAV daemon & verify `docker-verify` on CI (Items 1 & 5). |
| `STRIDE-T4` | Altering published exam marks silently or CSV formula injection in exports | Published exam results locked against bulk edits; changes require `/revise` with reason + old/new audit log; grade boundaries snapshotted at publication; CSV cells starting with `=`, `+`, `-`, `@` prefixed/sanitized. | [exams.e2e-spec.ts](../apps/api/test/exams.e2e-spec.ts), [csv-template.spec.ts](../apps/api/src/common/utils/csv-template.spec.ts) | Covered by unit & E2E suites. |
| `STRIDE-T5` | Email header injection (`\r`/`\n`/`\0`) or SSTI/XSS via notification templates | CR/LF/NUL check on email subjects and recipients; HTML-escaping template renderer for both subject and body variables; closed Zod schemas stripping unknown properties. | [SECURITY.md](../SECURITY.md), [zod-validation.pipe.ts](../apps/api/src/common/pipes/zod-validation.pipe.ts) | Configure SPF/DKIM/DMARC & India TRAI DLT in deployment (Item 5). |

### R — Repudiation
| Threat ID | Threat Scenario | Existing Mitigations | Code / Test Evidence | Residual Risk / Phase 4 Gate |
| --- | --- | --- | --- | --- |
| `STRIDE-R1` | Admin/Staff denies altering marks, roles, fees, DSAR erasure, or viewing sensitive PII | Append-only `audit_logs` table with PostgreSQL `UPDATE`/`DELETE` revoked from `sms_app`; all auth events, role edits, break-glass grade accesses (requiring header/body justification), fee reconciliations/voids, salary reads, DSAR steps, and report exports emit structured audit entries with `requestId` & `actorUserId`. | [audit.service.ts](../apps/api/src/modules/audit/audit.service.ts), [SECURITY.md](../SECURITY.md) | Forward Pino JSON + PostgreSQL logs to tamper-evident central SIEM in production (Item 6). |

### I — Information Disclosure
| Threat ID | Threat Scenario | Existing Mitigations | Code / Test Evidence | Residual Risk / Phase 4 Gate |
| --- | --- | --- | --- | --- |
| `STRIDE-I1` | Cross-tenant/cross-child/cross-class IDOR reading another student's grades, fees, attendance, loans, or DSAR export | Dual defense: CASL scoped filters (`OWN_CLASSES` / `OWN_CHILDREN` / `OWN`) **plus** PostgreSQL `FORCE ROW LEVEL SECURITY` on `public` tables (`relrowsecurity` + `relforcerowsecurity` CI check vs `_prisma_migrations` allowlist); negative E2E tests for cross-child & cross-class requests. | [casl-ability.factory.ts](../apps/api/src/modules/roles/casl-ability.factory.ts), [academics-staff.e2e-spec.ts](../apps/api/test/academics-staff.e2e-spec.ts) | Add browser-level cross-child/cross-class Playwright E2E assertions (Item 3). |
| `STRIDE-I2` | Public admissions enumeration (probing phone/email/reference numbers) or error stack leakage | Public intake uses `PUBLIC_ADMISSIONS_INTAKE` (`INSERT`-only); status lookup uses uniform non-enumerable responses (`PUBLIC_STATUS_LOOKUP` requiring CSPRNG reference + contact second factor) + per-reference rate limits; `AllExceptionsFilter` suppresses internal stacks from HTTP clients. | [all-exceptions.filter.ts](../apps/api/src/common/filters/all-exceptions.filter.ts), [SECURITY.md](../SECURITY.md) | Verify timing uniformity under production load (Item 4). |
| `STRIDE-I3` | PII leakage via Pino logs, webhook payloads, Swagger UI, or unencrypted DB backups | Pino `redact` strips auth headers, cookies, passwords, tokens, `govId`, `bankAccount`, `monthlySalary`, `medicalNotes`, `card`, `bodyTemplate`, `phone`, `guardianPhone`; webhooks use Zod `.strip()` allowlist before DB insert; Swagger disabled when `NODE_ENV=production`; AES-256-GCM field encryption. | [app.module.ts](../apps/api/src/app.module.ts), [main.ts](../apps/api/src/main.ts), [crypto.service.ts](../apps/api/src/common/crypto/crypto.service.ts) | Execute encrypted backup restore drill + key-rotation procedure (Item 6). |
| `STRIDE-I4` | Re-identification via small-group report aggregates or replay of DSAR export links | Reports enforce `<5` small-group suppression inside caller RLS context (never system context); DSAR exports expire in `300s` and lock `exportDownloadedAt` atomically on first download (`single-use`). | [privacy.repository.ts](../apps/api/src/modules/privacy/privacy.repository.ts), [reports.e2e-spec.ts](../apps/api/test/reports.e2e-spec.ts) | Add performance/volume tests on 2,000-student dataset (Item 4). |

### D — Denial of Service
| Threat ID | Threat Scenario | Existing Mitigations | Code / Test Evidence | Residual Risk / Phase 4 Gate |
| --- | --- | --- | --- | --- |
| `STRIDE-D1` | Auth brute-force, DSAR flood, order creation flood, or CAPTCHA spam exhausting DB/S3/queues | Redis-backed `ThrottlerGuard` (`RedisThrottlerStorage`) globally (`120 req/min` in non-test) + tight per-route throttles on `/auth/login`, `/fees/invoices/:id/razorpay-order`, `/privacy/dsar`, and public admissions/OTP; bounded pagination (`max 100`) & CSV row caps (`1000`); async BullMQ queue offloading for large reports & reconciliation. | [redis-throttler.storage.ts](../apps/api/src/common/redis/redis-throttler.storage.ts), [common.schema.ts](../packages/shared/src/schemas/common.schema.ts) | Benchmark p95 latencies with `k6`/`autocannon` (Item 4). |
| `STRIDE-D2` | Razorpay gateway outages leaving orders permanently `PENDING` | Scheduled `FeesReconciliationService` (`fees-reconciliation` BullMQ worker) sweeps stale pending orders against Razorpay API and expires orders past a `5`-minute grace cutoff. | [fees-reconciliation.service.ts](../apps/api/src/modules/fees/fees-reconciliation.service.ts) | Configure Redis/BullMQ dead-letter alerts in Ops monitoring (Item 6). |

### E — Elevation of Privilege
| Threat ID | Threat Scenario | Existing Mitigations | Code / Test Evidence | Residual Risk / Phase 4 Gate |
| --- | --- | --- | --- | --- |
| `STRIDE-E1` | Horizontal or vertical privilege escalation via missing decorators or role/permission edits | Global `PoliciesGuard` fails closed (`403`) on any route lacking `@CheckPolicies(...)` or `@SkipPolicyCheck()`; `SUPER_ADMIN` lacks wildcard access and cannot read `grades` / `students_sensitive` without audited break-glass/grant; non-Super-Admin cannot assign roles exceeding own grants; users cannot self-assign roles (`self_role_assignment_blocked`); `SUPER_ADMIN_IMMUTABLE_GRANTS` prevent admin lockout. | [policies.guard.ts](../apps/api/src/common/guards/policies.guard.ts), [roles.service.ts](../apps/api/src/modules/roles/roles.service.ts), [roles.service.spec.ts](../apps/api/src/modules/roles/roles.service.spec.ts) | Automated endpoint policy matrix test verifies 100% route coverage (Item 2). |
| `STRIDE-E2` | Bypassing Maker-Checker on fee adjustments/library fine waivers or DPDP erasure | `FeesService.decideAdjustment` blocks self-approval (`existing.requestedById === actor.userId`); `PrivacyService.executeDsar` enforces first approver (`APPROVE_ERASURE`), active legal-hold check, grace period, and distinct second approver (`COMPLETE`). | [fees.service.ts](../apps/api/src/modules/fees/fees.service.ts), [privacy.service.ts](../apps/api/src/modules/privacy/privacy.service.ts) | Re-verify after DB backup/restore via manifest replay runbook (Item 6). |
| `STRIDE-E3` | Unsafe sandbox/dev settings (`builtin_hmac` CAPTCHA, stub scanner, Mailpit, `rzp_test_*`) leaking into production | `ProductionSecurityGuard` (`OnModuleInit` + `assertProductionSecurityConfig`) aborts process boot in `NODE_ENV=production` if any dev/stub provider is configured. | [production-guard.ts](../apps/api/src/common/config/production-guard.ts), [production-guard.spec.ts](../apps/api/src/common/config/production-guard.spec.ts) | Include in pre-launch Go-Live checklist (Items 5 & 7). |
