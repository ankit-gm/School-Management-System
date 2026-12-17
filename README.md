# School Management System (SMS)

Multi-role School Management System with defense-in-depth authorization (NestJS + CASL + PostgreSQL `FORCE ROW LEVEL SECURITY`), mandatory TOTP MFA for privileged and financial roles, AES-256-GCM field-level encryption, bilingual English/Hindi (`en` & `hi`) UI + Devanagari PDF generation, Razorpay test-mode payments, and India DPDP Act parental-consent and DSAR/erasure workflows.

## Modules Implemented

- **Core Security & Governance (`auth`, `roles`, `audit`, `settings`, `health`):** Cookie-based JWT + refresh rotation, TOTP MFA + break-glass justification, deny-by-default CASL RBAC (`ALL`, `OWN_CLASSES`, `OWN_CHILDREN`, `OWN`), immutable audit logging, and dynamic maker-checker thresholds.
- **School Operations (`students`, `academics`, `staff`, `attendance`, `exams`, `library`):** Enrollments and guardian links, subjects/timetable with room-clash and substitution checks, invite-based staff onboarding/offboarding + teacher directory sync, bulk attendance alerts, grade-scale snapshotting + Devanagari PDF report cards, and concurrent book checkout + fine routing.
- **Finance (`fees`):** Server-computed Razorpay test-mode orders with idempotency keys, HMAC-verified atomic webhooks, `ReconciliationException` queue + scheduled BullMQ sweep, gapless financial-year receipt/credit-note numbering, and maker-checker fee waivers/refunds.
- **Public Intake, Comms & Privacy (`admissions`, `communications`, `privacy`, `reports`):** Rate-limited CAPTCHA + OTP-verified admissions enquiry, pluggable malware scan + image metadata stripping, BullMQ email/SMS notifications (CR/LF + template escaping, Mailpit locally), DSAR single-use exports, dual-approved legal-hold-checked erasure/anonymisation, and RLS-scoped formula-safe CSV reports.

## Tech Stack

- **Monorepo:** `pnpm@11.8.0` workspaces + `turborepo` (`node >=26.0.0 <27.0.0` via `.nvmrc`)
- **Frontend (`apps/web`):** Next.js 15 App Router, React 19, Tailwind CSS, React Hook Form + Zod, TanStack Query, `next-intl` (`en` & `hi`), edge/middleware route protection & nonce CSP headers, Playwright + `@axe-core/playwright` (WCAG 2.1 AA)
- **Backend (`apps/api`):** NestJS 12 (`Controller -> Service -> Repository`), OpenAPI/Swagger, BullMQ + Redis 7, Redis-backed rate limiting, S3/MinIO presigned URLs, Vitest + Stryker mutation testing (`>= 82%` break threshold)
- **Shared (`packages/shared`):** Single source of truth for Zod schemas, RBAC permission constants, bounded pagination helpers, and canonical API error codes
- **Database:** PostgreSQL 16 + Prisma 6 ORM + 18 versioned migrations + `FORCE ROW LEVEL SECURITY` (`sms_app` non-owner `NOBYPASSRLS` runtime role vs `sms_migrator` migration role, `InitPlan`-optimized scalar subqueries, and transaction-local `set_config` pooling isolation)

## Quick Start (Local)

1. **Copy environment template and configure secrets:**

   ```bash
   cp .env.example .env
   ```

   Set `JWT_ACCESS_SECRET`, `CSRF_SECRET`, `ENCRYPTION_KEYS_JSON` (32-byte base64 AES-256-GCM key), `BLIND_INDEX_HMAC_SECRET`, and database credentials in `.env`. (Production refuses to boot with test/stub keys or `rzp_test_` / sandbox providers.)

2. **Start infrastructure (Docker):**

   ```bash
   docker compose up -d
   ```

3. **Install dependencies, run migrations, and seed demo data:**

   ```bash
   pnpm install
   pnpm --filter @sms/shared build
   pnpm --filter @sms/api prisma:migrate:deploy
   pnpm --filter @sms/api prisma:generate
   pnpm --filter @sms/api prisma:seed
   ```

4. **Run apps in development:**
   ```bash
   pnpm dev
   ```
   - Web UI: http://localhost:3000 (supports `/en` and `/hi`)
   - API Swagger Docs: http://localhost:4000/api/docs
   - Health Probes: `GET /api/v1/health/live`, `GET /api/v1/health/ready`

## Verification & Benchmarking Scripts

- `pnpm build` — Build `@sms/shared`, `@sms/api`, and `@sms/web`
- `pnpm lint` & `pnpm typecheck` — Workspace ESLint and `tsc --noEmit` checks
- `pnpm test:coverage` — Unit + integration/RLS tests (`vitest run --coverage`)
- `pnpm test:e2e` — Playwright end-to-end + `axe-core` accessibility & security-header suite against an isolated `sms_e2e` database
- `pnpm test:mutation` — Stryker mutation testing on guards, auth, roles, and fees (`82%` CI break threshold)
- `pnpm audit --audit-level=high` — Workspace dependency vulnerability gate
- `apps/api/prisma/seed-benchmark.ts` — Synthetic scale seeder (2,000 students, 5 years / 1.8M attendance rows) used for `EXPLAIN ANALYZE` and `autocannon` load testing
- **Wiki Secret Scan (`gitleaks`):** Clone `https://github.com/ankit-gm/School-Management-System.wiki.git` and run `gitleaks git . -v --redact` before pushing wiki edits (GitHub Actions scans the code repo via `.gitleaks.toml`; the `.wiki.git` repo is scanned separately because GitHub hosts wikis as a sibling git repository).

## Security & Legal Posture

Code-level and DB-level controls (CASL RBAC, PostgreSQL `FORCE ROW LEVEL SECURITY`, TOTP MFA, field encryption, CSRF, rate limiting, secret scanning, and DSAR/consent workflows) are implemented in the repository. **Full system assurance remains pending** until completion of:
1. Independent penetration testing,
2. Formal legal review of DPDP Act / TRAI SMS DLT policies and notices, and
3. Production deployment hardening ([docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md)) plus closing [DEFERRED_CHECKS.md](DEFERRED_CHECKS.md) (`DC-1..DC-4`).

## Demo Accounts (Local Development Only)

For local development accounts, check the **local seed output** printed when running `pnpm --filter @sms/api prisma:seed` (the script outputs the development password and TOTP secret for mandatory-MFA accounts such as `SUPER_ADMIN`, `PRINCIPAL`, and `ACCOUNTANT`). `seed.ts` refuses to run when `NODE_ENV=production`.

| Role                 | Email                      |
| -------------------- | -------------------------- |
| Super Admin          | `superadmin@school.local`  |
| Principal            | `principal@school.local`   |
| Academic Coordinator | `coordinator@school.local` |
| Teacher (Grade 5-A)  | `teacher@school.local`     |
| Teacher (Grade 6-A)  | `teacher2@school.local`    |
| Accountant           | `accountant@school.local`  |
| Admissions           | `admissions@school.local`  |
| Librarian            | `librarian@school.local`   |
| Parent (Kabir Rao)   | `parent@school.local`      |
| Student (Kabir Rao)  | `student@school.local`     |

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — System architecture, RLS patterns, and deployment topology
- [SECURITY.md](SECURITY.md) — Implemented security controls, system-context DB permissions, DPDP/DLT engineering safeguards (pending legal review & pen test), and breach runbook
- [DEFERRED_CHECKS.md](DEFERRED_CHECKS.md) — Open pre-production gates (`DC-1..DC-4`: container suite, CI green run, gitleaks, GitHub repo protections)
- [docs/THREAT_MODEL_STRIDE.md](docs/THREAT_MODEL_STRIDE.md) — STRIDE threat model including insider, backup-theft, and supply-chain threats
- [docs/OWASP_ASVS_L2_CHECKLIST.md](docs/OWASP_ASVS_L2_CHECKLIST.md) — OWASP ASVS Level 2 verification evidence
- [docs/ENDPOINT_ROLE_SCOPE_MATRIX.md](docs/ENDPOINT_ROLE_SCOPE_MATRIX.md) — Generated per-endpoint role & scope matrix
- [docs/PERMISSION_MATRIX.md](docs/PERMISSION_MATRIX.md) — Role-to-resource permission and scope definitions
- [docs/PERFORMANCE_BENCHMARKS.md](docs/PERFORMANCE_BENCHMARKS.md) — Synthetic scale `EXPLAIN ANALYZE`, `InitPlan`, 1-conn pooling, and `autocannon` latency results
- [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md) — Production Docker images, TLS reverse proxy (`infra/nginx/sms-proxy.conf`), Secrets Manager, PostgreSQL role separation, ClamAV, S3, SMTP/DLT, and `ProductionSecurityGuard` checklist
- [docs/OPERATIONS_RUNBOOK.md](docs/OPERATIONS_RUNBOOK.md) — Pino PII-redacted logging, audit hash-chain & fail-closed behavior, internal-only `/metrics` & `/ready`, Alertmanager routing, `1.8M`-row `AES-256-GCM` backup/restore drill & external erasure ledger, comprehensive key rotation, and breach runbook (`[LEGAL REVIEW PLACEHOLDER]`)
- [docs/PENTEST_SCOPE.md](docs/PENTEST_SCOPE.md) — External penetration testing scope featuring the 26 intentionally broader DB-policy priority tables and Group B security flows
- [docs/GO_LIVE_CHECKLIST.md](docs/GO_LIVE_CHECKLIST.md) — 3-stage pilot rollout plan, support escalation table, and mandatory pre-go-live gates (blocking real PII until closed)
- [docs/ONBOARDING_EN.md](docs/ONBOARDING_EN.md) & [docs/ONBOARDING_HI.md](docs/ONBOARDING_HI.md) — Bilingual English and Hindi onboarding guides for Administrators, Teachers, and Parents
- [docs/DEPENDENCY_LICENSES_AND_PINNING.md](docs/DEPENDENCY_LICENSES_AND_PINNING.md) — Dependency licenses, exact pinning policy, audit triage, and Next 15 LTS plan
- [docs/ERD.md](docs/ERD.md) — Database schema and entity relationships
- [docs/FOLDER_STRUCTURE.md](docs/FOLDER_STRUCTURE.md) — Monorepo layout
- [docs/RAZORPAY_TEST_GUIDE.md](docs/RAZORPAY_TEST_GUIDE.md) — End-to-end Razorpay test-mode setup & warnings
- [docs/BACKUP_RESTORE.md](docs/BACKUP_RESTORE.md) — Backup & restore procedure
- [CONTRIBUTING.md](CONTRIBUTING.md) — Commit conventions and development workflow
