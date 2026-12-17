# Changelog

This changelog summarizes the major platform phases and hardening milestones preserved across squashed merges on `main`.

---

## [Unreleased] — Pre-Live Hardening & `PRE-LIVE-1` (`phase4-prelive-hardening`)

- **Dependabot Grouping & Review:** Grouped scheduled monthly `version-updates` in [.github/dependabot.yml](.github/dependabot.yml) (`vitest`, `typescript-eslint`, `aws-sdk`, and `minor-and-patch`) while keeping security updates immediate and major `prisma` / `@prisma/client` bumps ignored; documented `@casl/ability` v6 -> v7 notes and `argon2@0.45.3` / `tsup@9.0.0` CI review requirements in [docs/DEPENDENCY_LICENSES_AND_PINNING.md](docs/DEPENDENCY_LICENSES_AND_PINNING.md).
- **Benchmark Re-Run & DB Function Hardening:** Re-verified all 4 `autocannon` peak scenarios on `sms_bench` (1.8M rows) with the active `audit_logs` SHA-256 hash-chain trigger, added automated `pg_proc` catalog checks confirming every `SECURITY DEFINER` function pins `search_path`, and added concurrent audit-write chain tests.
- **Scheduled Audit Export & Pseudonymous Erasure Ledger:** Added repeatable scheduled audit-chain export with missed-run Prometheus metric/alert (`SmsAuditExportMissed`), converted external DPDP erasure ledger entries to keyed HMAC pseudonymous tokens (`userHash`, `studentHash`, `dsarHash` — zero raw IDs or PII), enforced operator identity auditing + RLS guardrails on `bulk-import.ts`, and flagged [docs/ONBOARDING_HI.md](docs/ONBOARDING_HI.md) for native-speaker review.
- **`PRE-LIVE-1` Production Email & TRAI SMS DLT Adapters:** Implemented provider interfaces, authenticated TLS SMTP / HTTP mail transport, TRAI DLT (`entity_id`, `template_id`) SMS adapter, HMAC-signed delivery callback endpoint, retries with dead-letter handling, zero PII/body logging, and `ProductionSecurityGuard` startup refusal for sandbox transports.

---

## Phase 4 Items 5–7 (`2bbe779`, `d7ede5f`)

- **Item 5 — Deployment Guide & RLS Follow-Ups:**
  - Hardened `guardians` (Parent `OWN_CHILDREN`, Teacher `OWN_CLASSES`, named staff) and `audit_logs` (`SYSTEM_AUDIT` blind `INSERT`-only, strict `SELECT` roles) RLS policies ([migration 20261214120000](apps/api/prisma/migrations/20261214120000_harden_guardians_and_audit_logs_rls/migration.sql)), plus a 56-table DB-vs-API inventory in [SECURITY.md](SECURITY.md).
  - Authored [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md), multi-stage non-root Dockerfiles (`node:26-alpine`), `ProductionSecurityGuard`, and CI `docker-verify` booted container smoke test ([.github/workflows/ci.yml](.github/workflows/ci.yml)).
- **Item 6 — Operations, Backups, Metrics & Audit Chain:**
  - Added Pino structured logging with strict PII field redaction (`logging-redaction.spec.ts`), `/health`, `/ready` (`503` on outage), zero-PII Prometheus `/metrics` & `/api/v1/health/metrics`, [infra/nginx/sms-proxy.conf](infra/nginx/sms-proxy.conf) internal-network proxy isolation, and Alertmanager rules/routing ([infra/alerts/prometheus-alerts.yml](infra/alerts/prometheus-alerts.yml), [infra/alerts/alertmanager.yml](infra/alerts/alertmanager.yml)).
  - Added streaming authenticated `AES-256-GCM` backup & timed restore drills (`scripts/ops/backup-db.sh`, `backup-crypto.mjs`, `restore-drill.sh`) verified against the 1.8M-row `sms_bench` database (`36.2s` full recovery), plus external erasure ledger replay (`reapply-erasure-manifest.ts`), field-encryption key rotation across all 8 encrypted columns (`rotate-encryption-keys.ts`), blind-index HMAC recomputation (`rotate-blind-index-hmac.ts`), `audit_logs` `SHA-256` hash-chain trigger (`20261217120000_audit_hash_chain`), and [docs/OPERATIONS_RUNBOOK.md](docs/OPERATIONS_RUNBOOK.md).
- **Item 7 — Pilot & Go-Live Readiness:**
  - Created [docs/PENTEST_SCOPE.md](docs/PENTEST_SCOPE.md), [docs/GO_LIVE_CHECKLIST.md](docs/GO_LIVE_CHECKLIST.md), [docs/ONBOARDING_EN.md](docs/ONBOARDING_EN.md), [docs/ONBOARDING_HI.md](docs/ONBOARDING_HI.md), and RLS-aware CSV bulk import tooling (`apps/api/prisma/bulk-import.ts`) with `--dry-run`, error JSON reports, and transactional rollback.
- **Dependencies:** Upgraded `@casl/ability` (`7.1.4`), `vitest` + `@vitest/coverage-v8` (`5.1.2`), `@hookform/resolvers` (`7.0.13`), `typescript-eslint` (`8.75.0`), `@aws-sdk/client-s3` (`3.1188.0`), `lucide-react` (`1.89.0`), `next-intl` (`4.17.2`), `lint-staged` (`17.7.0`), and `actions/upload-artifact` (`v7.0.2`).

---

## Phase 4 Items 1–4 (`d6ebca9`, `371979d`, `d8bfd85`)

- **Item 1 — Security Architecture, Threat Modeling & Guardrails:** Authored [docs/THREAT_MODEL_STRIDE.md](docs/THREAT_MODEL_STRIDE.md), [docs/OWASP_ASVS_L2_CHECKLIST.md](docs/OWASP_ASVS_L2_CHECKLIST.md), [docs/ENDPOINT_ROLE_SCOPE_MATRIX.md](docs/ENDPOINT_ROLE_SCOPE_MATRIX.md), per-endpoint role x scope behavioural E2E matrix (`endpoint-behaviour.e2e-spec.ts`), `gitleaks` CI scanning, and `DB` `FORCE ROW LEVEL SECURITY` policy snapshot verification (`rls-snapshot.e2e-spec.ts`).
- **Item 2 — Test Coverage, Mutation Testing & Dependency Hardening:** Raised auth/roles/guards/fees/exams coverage >= 85–90%, configured Stryker mutation testing (`>= 82%` break threshold -> `87.37%`), pinned exact npm versions, SHA-256 Docker digests, and 40-char Action commit SHAs, and documented audit findings.
- **Item 3 — End-to-End & Accessibility (`Playwright` + `@axe-core/playwright`):** Added 20 Playwright E2E specs verifying per-role MFA logins, nav/URL isolation, Razorpay test webhook payment settlement, exam publication gating, DSAR export, public OTP admissions flow, Hindi Devanagari rendering, WCAG 2.1 AA axe audits, keyboard navigation, Next.js middleware redirects, CSP nonces, and cookie attributes.
- **Item 4 — Performance & Scale Benchmarks (`sms_bench` 1.8M rows):** Added synthetic benchmark seeder (`seed-benchmark.ts`), 16 targeted composite indexes + PostgreSQL `InitPlan` RLS query rewrites (`20261213170000`, `20261213173000`), single-connection `set_config(..., true)` pooling verification (`rls-pooling.e2e-spec.ts`), batch SQL upserts eliminating N+1 loops, Fee order idempotency `P2002` fix, and `autocannon` peak benchmarks ([docs/PERFORMANCE_BENCHMARKS.md](docs/PERFORMANCE_BENCHMARKS.md)).

---

## Phases 0–3 — Core Platform Modules

- **Foundation & Auth (`Phase 0–1`):** NestJS 12 API + Next.js 15 App Router monorepo (`pnpm` + `turborepo`), `@sms/shared` Zod contracts & CASL permission constants, cookie JWT + refresh token rotation + reuse detection, TOTP MFA (`otplib` + Argon2id backup codes), `AES-256-GCM` field encryption, CSRF double-submit + `Origin` checks, and initial PostgreSQL `FORCE ROW LEVEL SECURITY` (`sms_app` `NOBYPASSRLS`).
- **School Operations & Finance (`Phase 2`):** Students, Guardians, Staff onboarding/offboarding, Academics/Timetable (clash & substitution checks), Bulk Attendance, Exams/Grade-Scales + bilingual Devanagari PDF report cards (`pdfkit`), Razorpay test-mode Checkout + HMAC webhooks + gapless FY receipt/credit-note numbering + Maker-Checker waivers/refunds + BullMQ reconciliation sweep.
- **Admissions, Communications, Library & DPDP Privacy (`Phase 3`):** Public admissions enquiry with CAPTCHA + OTP, malware-scanned upload handling + `sharp` EXIF stripping, BullMQ notification queue + opt-out preferences, Library circulation & fine routing, formula-safe CSV report exports, DPDP parental consent tracking, and dual-approved verifiable DSAR Export & Erasure workflows.
