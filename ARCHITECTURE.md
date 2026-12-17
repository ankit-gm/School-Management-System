# Architecture — School Management System (SMS)

## 1. Architectural Goals & Principles

- **Defense-in-Depth Access Controls (OWASP Top 10 / ASVS L2 Reference):** Implemented deny-by-default authorization on API endpoints, application-layer CASL + PostgreSQL Row-Level Security (RLS), Zod input/output boundaries, field-level encryption for sensitive PII, and an append-only audit trail. _(Independent penetration testing, legal review, and production deployment hardening remain pending before live use.)_
- **Clean Layered Architecture:** Every backend feature module enforces `Controller -> Service -> Repository`. Controllers handle HTTP/DTOs/guards only; Services contain domain rules, transactions, and CASL checks; Repositories encapsulate Prisma queries and RLS context.
- **Single Source of Truth:** `packages/shared` exports Zod validation schemas, TypeScript types, error codes, and RBAC resource/action constants consumed by both `apps/web` and `apps/api`.
- **Modularity & Maintainability:** Feature-based folders, small focused files, structured Pino logging with PII redaction, RFC 7807-aligned error responses, and automated CI checks.

---

## 2. High-Level System Topology

```mermaid
flowchart LR
    User["Browser / Mobile Web (Next.js App Router)"]
    Web["apps/web (Next.js + Tailwind + shadcn/ui + TanStack Query)"]
    API["apps/api (NestJS REST + OpenAPI/Swagger + BullMQ Workers)"]
    PG["PostgreSQL 16 (Prisma ORM + RLS)"]
    Redis["Redis 7 (Sessions, Rate Limits, BullMQ Queues)"]
    MinIO["S3 / MinIO (Private Buckets, Signed URLs)"]
    SMTP["Email / SMS Gateway"]

    User -->|HTTPS / TLS| Web
    User -->|HTTPS + httpOnly Cookies + CSRF| API
    Web -->|SSR / Server Actions / API Proxy| API
    API -->|Prisma + RLS Session Vars| PG
    API -->|ioredis| Redis
    API -->|Presigned URLs & Uploads| MinIO
    API -->|BullMQ Jobs| SMTP
```

### Key Architectural Decisions (Sensible Defaults)

| Decision                | Choice                                                                                                                                                      | Rationale                                                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Monorepo layout         | `pnpm` workspaces + `turborepo`                                                                                                                             | Fast deterministic installs, shared workspace packages, cached lint/typecheck/test pipelines.                                                       |
| Prisma location         | `apps/api/prisma`                                                                                                                                           | Keeps DB client generation isolated to the backend/worker runtime and avoids Next.js bundler conflicts; shared contracts live in `packages/shared`. |
| Auth tokens             | 15-min JWT access token + 7-day rotating opaque refresh token in `httpOnly`, `Secure`, `SameSite=Lax`/`Strict` cookies + CSRF token & strict `Origin` check | Limits XSS token theft, stops cross-site forged mutations, and enables instant revocation and reuse detection.                                      |
| DB Privilege Separation | `sms_migrator` (migrations only) vs `sms_app` (non-owner, `NOBYPASSRLS`)                                                                                    | Ensures PostgreSQL RLS cannot be accidentally bypassed by the runtime application connection.                                                       |
| MFA Enforcement         | Mandatory TOTP MFA for `SUPER_ADMIN`, `PRINCIPAL`, and `ACCOUNTANT`; optional for other roles                                                               | Protects administrative, school-wide, and financial mutation paths from credential compromise.                                                      |
| Payment Gateway         | Razorpay (server-created orders, `HMAC-SHA256` webhook verification, idempotency keys)                                                                      | Prevents client-side amount tampering and duplicate payment/receipt issuance on webhook retries.                                                    |
| Authorization           | Data-driven DB roles/permissions + CASL (`@casl/ability`) + PostgreSQL RLS                                                                                  | Supports dynamic Super Admin permission editing, attribute-based scoping (own classes/children), and DB-level isolation.                            |
| Validation              | Shared Zod schemas (`packages/shared`) + NestJS `ZodValidationPipe` + RHF `zodResolver`                                                                     | Guarantees identical validation rules across client forms and API boundaries without duplicate schemas.                                             |
| Field Encryption        | AES-256-GCM envelope/field encryption with key versioning (`kid`)                                                                                           | Protects government IDs, medical notes, and TOTP secrets at rest even if DB backups or snapshots are exposed.                                       |
| Internationalization    | `next-intl` (`en`, `hi`)                                                                                                                                    | Full App Router SSR/client support with locale-aware date/number/currency formatting.                                                               |

---

## 3. Backend Layering & Request Lifecycle

Every API request flows through a deterministic security and execution pipeline:

```text
Incoming HTTP Request
  1. Helmet Security Headers + Strict CORS + Request-ID (X-Request-Id)
  2. Pino Structured HTTP Logger (redacts Authorization, Cookie, password, otp, tokens)
  3. Redis-backed Rate Limiter (global + stricter auth/login/OTP limits)
  4. Cookie Parser + CSRF Verification (Double-submit token + Origin check on mutating routes)
  5. JwtAuthGuard (global APP_GUARD; requires explicit @Public() to opt out)
  6. PoliciesGuard (global APP_GUARD; requires @CheckPolicies() on every protected route — fail-closed)
  7. ZodValidationPipe (validates body, query, params; strips unknown keys)
  8. Controller (maps request -> service call -> serialized Response DTO)
  9. Service (executes business rules, CASL subject-level checks, triggers BullMQ jobs, writes AuditLog)
 10. Repository (runs inside Prisma RLS transaction context `SET LOCAL app.*`)
 11. Global Exception Filter (maps domain/Prisma/Zod errors to consistent JSON without stack leaks)
```

### Fail-Closed Authorization

- **Frontend / Edge vs. API Authority:** Next.js edge middleware ([apps/web/src/middleware.ts](apps/web/src/middleware.ts)) checks cookie presence (`sms_access`) strictly for **UX pre-render redirects** and emits per-request CSP nonces (`script-src 'self' 'nonce-...'`, zero `'unsafe-eval'`). Client nav filtering in [dashboard-shell.tsx](apps/web/src/components/layout/dashboard-shell.tsx) is likewise UX-only; the NestJS API + PostgreSQL RLS layer is the sole authoritative security boundary.
- Both `JwtAuthGuard` and `PoliciesGuard` are registered globally (`APP_GUARD`).
- Any route **without** `@Public()` requires a valid, non-revoked access token.
- Any authenticated route **without** `@CheckPolicies(...)` (unless marked `@SkipPolicyCheck()` for self-service endpoints like `/auth/me` or `/health`) is **rejected with `403 Forbidden`** by default.
- Collection queries apply CASL `accessibleBy` / Prisma `where` filters **and** execute inside a PostgreSQL RLS context.
- Single-record reads/mutations fetch the record via repository and verify `ability.can(action, subject('Resource', record))` before returning or mutating.

---

## 4. Authentication, Sessions & MFA Flow

1. **Password Hashing:** Argon2id (`memoryCost: 65536`, `timeCost: 3`, `parallelism: 1`) with per-user cryptographic salt.
2. **Brute-Force Protection:** Per-IP + per-email Redis counters lock login after 5 consecutive failures with exponential cooldown (15m -> 30m -> 60m) and emit an `AUTH_LOCKOUT` audit event.
3. **Token Issuance & Rotation:**
   - Access token: JWT (HS256 with 64-byte secret, `iss`, `aud`, `sub`, `jti`, `sid`, `roleIds`, `mfaVerified`, 15m expiry) stored in `httpOnly`, `Secure`, `SameSite=Lax`, `Path=/` cookie `sms_access`.
   - Refresh token: 256-bit cryptographically random opaque token stored in `httpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/v1/auth` cookie `sms_refresh`. Only its SHA-256 hash is stored in `UserSession`.
   - **Reuse Detection:** Each refresh rotates the token within a `familyId`. Presenting an already-rotated token immediately revokes the entire `familyId` session tree and logs `AUTH_TOKEN_REUSE_DETECTED`.
4. **Mandatory & Optional TOTP MFA:**
   - **Mandatory** for `SUPER_ADMIN`, `PRINCIPAL`, and `ACCOUNTANT` (`role.mfaRequired = true`). If a user holding any of these roles has `mfaEnabled = false`, login issues a restricted `mfa_setup` token scoped strictly to `/auth/mfa/setup` and `/auth/mfa/enable`.
   - Optional (self-service) for all other roles.
   - TOTP secrets (`otplib`) are encrypted with AES-256-GCM before DB storage. 10 single-use backup codes are Argon2id-hashed.
   - During MFA challenge, a short-lived (5m) `mfa_pending` token only grants access to `/auth/mfa/verify`.

---

## 5. Authorization & PostgreSQL Row-Level Security (RLS)

### Application Layer (CASL + DB Permissions)

- Permissions are modeled as `(resource, action, scope)` tuples stored in PostgreSQL (`permissions` table) and linked to `roles` via `role_permissions`.
- `scope` defines attribute-based constraints:
  - `ALL`: Full school-wide access.
  - `OWN_CLASSES`: Teacher's assigned `ClassSection` / `Subject` records (`classTeacherId` or `ClassSubjectTeacher`).
  - `OWN_CHILDREN`: Students linked via `StudentGuardian` where `guardian.userId == actor.id`.
  - `OWN`: Records owned by or representing the actor (`student.userId == actor.id`, `staff.userId == actor.id`, `user.id == actor.id`).

### Database Layer (PostgreSQL RLS Defense-in-Depth)

- The runtime API connects exclusively as `sms_app` (non-owner, `NOBYPASSRLS`), while Prisma migrations run as `sms_migrator`.
- Repositories execute queries inside `prisma.$transaction` that sets transaction-local GUCs:
  - `SET LOCAL app.user_id = '<uuid>'`
  - `SET LOCAL app.role_codes = '<comma-separated-role-codes>'`
- Sensitive tables (`students`, `student_documents`, `attendance_records`, `exam_results`, `report_cards`, `invoices`, `payments`) have `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`. Missing or empty `app.user_id` context **denies all rows by default** (fail-closed).
- Policies enforce:
  - Privileged roles scoped appropriately (`SUPER_ADMIN` has no implicit access to `grades`/`students_sensitive` unless explicitly granted and audit-logged), OR
  - Teacher assigned to the student's class section, OR
  - Parent linked in `student_guardians`, OR
  - Student matching `students.user_id = current_setting('app.user_id', true)`.

#### 5.1 Dedicated PostgreSQL Roles per System Context vs. Scoped GUC (`FORCE ROW LEVEL SECURITY`) Trade-offs

We evaluated replacing the `app.role_codes` GUC system contexts (`SYSTEM_WEBHOOK`, `SYSTEM_PRIVACY`, `SYSTEM_RETENTION`, `SYSTEM_NOTIF_WORKER`, `PUBLIC_ADMISSIONS_INTAKE`, `PUBLIC_STATUS_LOOKUP`) with dedicated PostgreSQL login roles (e.g., `sms_webhook`, `sms_privacy`, `sms_retention`, `sms_notif`, `sms_public_intake`) vs. our current architecture (`sms_app` + `NOBYPASSRLS` + table-wide `AS RESTRICTIVE` policies + static code guardrails):

| Dimension                                       | Option A: Dedicated PostgreSQL Roles (`sms_webhook`, `sms_privacy`, etc.)                                                                                                                                                 | Option B: Single `sms_app` (`NOBYPASSRLS`) + Scoped Transaction GUCs + `AS RESTRICTIVE` Policies (Chosen for Phase 3)                                                                                                                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SQL Injection / App Compromise Blast Radius** | Strongest OS/DB isolation: table/column `GRANT` privileges physically block access even before RLS evaluation.                                                                                                            | Enforced by `FORCE ROW LEVEL SECURITY` + `AS RESTRICTIVE` policies on every table in `public`; compromised app code executing raw SQL outside `withRlsContext` gets 0 rows, though arbitrary raw SQL _inside_ `sms_app` could call `set_config` unless constrained to parameterized Prisma queries. |
| **Connection Pooling (`PgBouncer` / Prisma)**   | Requires 6 separate PrismaClient instances and 6 distinct `PgBouncer` connection pools, multiplying idle DB connections by 6x–7x per API pod and complicating distributed transactions between normal and system actions. | Single PrismaClient connection pool compatible with transaction-mode pooling (`SET LOCAL` resets cleanly at `COMMIT`/`ROLLBACK`).                                                                                                                                                                   |
| **Migration & Secret Overhead**                 | Every new table requires explicit `GRANT` matrices across 7 DB roles and managing/rotating 6 separate DB credentials in Secrets Manager.                                                                                  | Single runtime credential in Secrets Manager; `restrict_sys_*` `DO $$` block automatically covers all `public` tables by default until explicitly allowlisted.                                                                                                                                      |

**Architectural Decision:** Keep **Option B** for Phase 3 velocity with layered mitigations (`AS RESTRICTIVE` default-deny across all `public` tables, parameterized `$executeRaw` only in `PrismaService.withRlsContext`, static AST guardrail tests forbidding system role names outside allowlisted repositories, and automated "nothing outside the allowlist" E2E tests per context). **Before Phase 4 multi-pod production scaling**, evaluate splitting `PUBLIC_*` and `SYSTEM_WEBHOOK` onto separate ingress workers/DB credentials if compliance audits require physical connection-pool separation.

---

## 6. Encryption, File Storage & Privacy Technical Controls

- **Field-Level Encryption (`CryptoService`):**
  - Algorithm: `AES-256-GCM` with random 12-byte IV and 16-byte auth tag, serialized as `v1:<kid>:<iv_b64>:<tag_b64>:<cipher_b64>`.
  - Fields encrypted at rest: `Student.govIdEncrypted`, `Student.medicalNotesEncrypted`, `Guardian.govIdEncrypted`, `StaffProfile.govIdEncrypted`, `StaffProfile.bankAccountEncrypted`, `User.totpSecretEncrypted`.
  - A limited non-diagnostic `Student.healthAlert` field (e.g., emergency allergy alert) is stored separately so assigned Teachers can act on safety alerts without accessing `medicalNotesEncrypted`.
  - Key rotation supported via `ENCRYPTION_KEYS_JSON` mapping `kid -> 32-byte base64 key` + `ENCRYPTION_ACTIVE_KID`.
- **S3 / MinIO File Storage:**
  - Buckets are strictly private (`sms-documents`, `sms-reports`, `sms-avatars`).
  - Uploads use short-lived (5-minute) presigned PUT URLs after server-side MIME allowlist + size validation; post-upload verification checks magic bytes / object metadata before persisting `StudentDocument`.
  - Downloads issue 60-second presigned GET URLs **only after** CASL + RLS authorization passes.
- **Privacy & Retention:**
  - Soft deletes (`deletedAt`, `deletedBy`) on domain entities; immutable append-only `AuditLog` (`REVOKE UPDATE, DELETE` at DB role level).
  - DSAR Export endpoint compiles a user/student JSON/ZIP bundle via BullMQ; Erasure/Anonymization endpoint scrubs PII and revokes sessions while retaining legally required financial ledger integrity (anonymized reference).

---

## 7. Async Processing, Observability & Frontend Architecture

- **BullMQ Queues (Redis):**
  - `notifications`: Email (SMTP/Nodemailer), SMS (pluggable adapter), and in-app notifications (e.g., absent alerts, fee reminders).
  - `documents`: Puppeteer/PDFKit generation of Report Cards and Fee Receipts stored in MinIO.
  - `privacy`: Async DSAR data export archive generation.
- **Health & Logging:**
  - `GET /api/v1/health/live` (process up) and `GET /api/v1/health/ready` (PostgreSQL, Redis, MinIO connectivity).
  - Pino JSON logs with `requestId`, `userId`, `route`, `durationMs`, and automatic redaction.
- **Frontend (`apps/web`):**
  - Next.js App Router with Server Components for shell/i18n and TanStack Query for authenticated data fetching & optimistic updates.
  - shadcn/ui + Tailwind CSS adhering to **WCAG 2.1 AA** (semantic landmarks, keyboard navigation, ARIA labels, ≥4.5:1 contrast, skip-to-content link, visible focus rings).
  - Dynamic navigation & UI affordances driven by the `/auth/me` permission payload (purely UX; backend enforces all security).
