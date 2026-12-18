# Pilot Rollout & Pre-Go-Live Gate Checklist (Phase 4, Item 7)

> [!CAUTION]
> **MANDATORY DATA PROTECTION STOP GATE:** **Do NOT load real student, parent, guardian, or staff PII** and **do NOT configure live payment credentials (`rzp_live_*`)** until **every single go-live gate (§3)** is completed, verified with recorded evidence, and signed off in writing by Project Owner, Principal, Security Lead, Finance Controller, and Legal/DPO.

---

## 1. Staged Pilot Rollout Plan

### Stage 1 — Internal Staff Rehearsal on Synthetic Data (Weeks 1–2)
- **Target Audience:** Principal, Super Admin, Academic Coordinator, Accountant, Admissions Officer, Librarian (`~10–15` internal staff accounts only).
- **Dataset:** Synthetic seed & CSV rehearsal batches only (zero real children or guardians).
- **Hardening Posture:** `NODE_ENV=production`, `ProductionSecurityGuard` green, TLS reverse proxy (`infra/nginx/sms-proxy.conf`) active, `RAZORPAY_MODE=test` (`rzp_test_*`), encrypted backups & restore drill verified in staging.
- **Activities:**
  1. Rehearse bulk CSV import (`apps/api/prisma/bulk-import.ts --dry-run` -> live -> `--rollback`) and review structured audit logs.
  2. Practice TOTP MFA enrollment + backup codes + break-glass access approval + dual-approved DSAR erasure + external ledger replay.
  3. Confirm internal Prometheus scraping (`/metrics` returning `403` from external IPs) and Slack/email/PagerDuty alert test firing.
- **Exit Gate:** Zero P1/P2 defects for `5` consecutive operating days; `restore-drill.sh` passed in staging.

### Stage 2 — Single Pilot Class Opt-In (Weeks 3–4)
- **Prerequisite:** All §3 Go-Live Checklist items signed off BEFORE transitioning out of synthetic-only data!
- **Target Audience:** `1` Grade/Section (`~30–40` students) with verifiable DPDP Act 2023 parental consent collected (`OTP_VERIFIED` / `SIGNED_FORM`), assigned class/subject teachers, and Principal + Accountant monitoring.
- **Scope:**
  - Morning attendance entry & automated guardian absence alerts (`en`/`hi`).
  - Timetable viewing and sample term fee collection + gapless FY receipt generation (`RCPT-...`).
  - Daily review of `audit_logs`, `audit_logs` hash chain continuity (`export-audit-chain.ts`), and `reconciliation_exceptions`.
- **Rollback Plan:** Any systemic ledger, RLS, or notification delivery defect triggers ingress maintenance mode and documented batch rollback / restore drill before resuming.

### Stage 3 — Full School Rollout
- **Scope:** All grades/sections onboarded class-by-class via validated bulk CSV batches (`--dry-run` first, `--rollback-manifest` saved per batch at `0o600`), bilingual English/Hindi welcome guides distributed ([ONBOARDING_EN.md](ONBOARDING_EN.md) & [ONBOARDING_HI.md](ONBOARDING_HI.md)), and live SLA monitoring active.
- **CSV Provenance & Encrypted Handling SOP:** Executing `apps/api/prisma/bulk-import.ts` (both import and `--rollback`) requires active `PRINCIPAL` or `SUPER_ADMIN` **password + single-use 6-digit TOTP MFA verification** entered exclusively via a **non-echoing interactive TTY prompt** (argv flags and environment credentials are explicitly refused, and replayed TOTP codes within ±120s are rejected). Every dry-run, live commit, and rollback attributes the authenticated operator's real `actorUserId`, `actorEmail`, DB roles, and `sourceCsvSha256` in `audit_logs`. Store source CSVs and `--error-report` / `--rollback-manifest` artifacts (`0o600`) solely on a full-disk encrypted volume (FileVault/LUKS) or inside an `age`/`gpg`-encrypted archive, and delete the ephemeral decryption key once finished (do **not** rely on in-place file overwriting/shredding tools, which are ineffective against SSD wear-leveling and APFS copy-on-write snapshots).

---

## 2. Support & Incident Escalation Contacts

Populate and verify every contact slot before Stage 2 cutover (commit zero personal phone numbers to git; store runtime directory in the private school ops wiki / Secrets Manager):

| Role / Escalation Tier | Designated Owner | Contact Channel | Target Ack SLA |
| --- | --- | --- | --- |
| Primary Platform On-Call | `[TO BE ASSIGNED — Ops/Engineering Lead]` | PagerDuty (`critical`) / `#sms-ops-alerts` | `15 min` (24×7 P1) |
| Database & Backup Lead | `[TO BE ASSIGNED — Infra/DBA]` | PagerDuty / `#sms-ops-alerts` | `15 min` |
| School Grievance Officer / DPO (DPDP Act 2023) | `[Configurable in school_settings]` | `privacy@school.example` | Per legal counsel SLA |
| School Principal (Academic & Emergency Approval) | `[Principal Name]` | Portal / Internal Escalation | `30 min` (school hours) |
| Finance Controller (Reconciliation & Live Razorpay) | `[Accountant / Finance Lead]` | `#sms-finance-alerts` / `accounts@school.example` | `2 hours` (business days) |
| Transactional Email & TRAI SMS DLT Vendor | `[SES / Postmark + DLT Aggregator Account]` | Vendor Enterprise Support Portal | `1 hour` |
| Razorpay Merchant Escalation | `[Razorpay Account Manager]` | Razorpay Dashboard / Priority Ticket | `1 hour` |

---

## 3. Mandatory Pre-Go-Live Sign-Off Checklist

Every row must transition from **PENDING** to **SIGNED OFF (with artifact/ticket/date)** before any real student data is entered or live payments enabled:

| Gate ID | Mandatory Requirement | Evidence Required | Sign-Off Owner | Status |
| --- | --- | --- | --- | --- |
| `GL-1` | **`PRE-LIVE-1` Mail & India TRAI SMS DLT Adapters Built & Tested** | Adapter interfaces + `nodemailer` TLS 1.2+ SMTP (`SmtpTlsMailProvider`) / SSRF-guarded HTTPS API (`HttpMailProvider`), TRAI DLT SMS (`TraiDltSmsProvider` requiring PE/Sender/Template IDs), BullMQ retry/dead-letter (`notifications:dlq`), hardened delivery callback (`POST /api/v1/communications/webhooks/delivery` with ±300s timestamp window, fail-closed Redis replay guard, secret rotation, `@Throttle`, and monotonic `QUEUED -> SENT -> DELIVERED/FAILED`), zero-PII logging, and `ProductionSecurityGuard` startup refusals implemented & tested (`comm-adapters.spec.ts`, `production-guard.spec.ts`, `admissions-communications.e2e-spec.ts`). Live DNS (SPF `-all`, DKIM, DMARC `p=reject`), live vendor API keys, and staging smoke send remain **PENDING** | Backend Lead + Comms Ops | **PENDING** *(code & tests complete; live DNS/credentials pending)* |
| `GL-2` | **Independent Penetration Test Completed** | Final external PT report ([PENTEST_BRIEF.md](PENTEST_BRIEF.md)) covering all 26 priority broader-policy tables ([PENTEST_SCOPE.md](PENTEST_SCOPE.md)) + Group B flows; all Critical/High/Medium findings remediated and re-tested | Security Lead + External Assessor | **PENDING** |
| `GL-3` | **`GOV-1` Legal Counsel & Native Hindi Review Sign-Off (DPDP Act 2023, Retention & Breach SLAs)** | Signed legal approval ([LEGAL_REVIEW_BRIEF.md](LEGAL_REVIEW_BRIEF.md)) covering minor parental-consent text (`en`/`hi`), native-speaker review sign-off for [ONBOARDING_HI.md](ONBOARDING_HI.md) and Hindi UI/PDF strings, statutory retention schedules + `AUDIT_WORM_LOCK_MODE=COMPLIANCE` retention days (`OPERATIONS_RUNBOOK.md §1.2–1.3`), TRAI DLT consent categories, and finalized statutory deadlines replacing every `[LEGAL REVIEW PLACEHOLDER]` in `OPERATIONS_RUNBOOK.md §5.2` | Legal Counsel + DPO + Hindi Reviewer | **PENDING** |
| `GL-4` | **Separate Finance Review Before Any Live Razorpay Key** | Finance sign-off after test-mode end-to-end verification of invoice creation, fee waivers/refunds (`MAKER_CHECKER_THRESHOLD_INR`), reconciliation exception workflow, gapless FY receipts/credit notes, and separate `RAZORPAY_WEBHOOK_SECRET` before switching `RAZORPAY_MODE=live` / `rzp_live_*` | Finance Controller + Accountant | **PENDING** |
| `GL-5` | **Staging Restore Drill Passed & WORM Write-Only Archive Tested** | Recorded staging execution of `scripts/ops/restore-drill.sh` on staging production-scale snapshot using `AES-256-GCM` dump + external append-only erasure ledger replay + `sms_app` `FORCE RLS` & audit hash-chain verification + staging WORM `GOVERNANCE` upload using separate-account write-only credentials ([STAGING_RUNBOOK.md](STAGING_RUNBOOK.md)) | Infra / SRE Lead | **PENDING** *(local 1.8M drill passed; staging run pending)* |
| `GL-6` | **All `DEFERRED_CHECKS.md` Gates Closed (`DC-1..DC-4`)** | Pasted green `gh run list` output confirming `quality-and-tests`, `secret-scan`, `docker-verify` (built-image Postgres/Redis smoke test), and `web-e2e`; GitHub branch protection & Dependabot confirmed active | Repo Admin + Release Lead | **OPEN** *(pending push & `gh run list`)* |
| `GL-7` | **Reverse Proxy Internal Isolation, Argon2id Hardware Tuning & Monitoring Active** | Production proxy ([infra/nginx/sms-proxy.conf](../infra/nginx/sms-proxy.conf)) verified returning `403` externally on `/metrics`, `/ready`, `/api/v1/health/metrics`, `/api/v1/health/ready`; external uptime monitor green on `/api/v1/health/live`; Argon2id parameters benchmarked on production container hardware ([DEPLOYMENT_GUIDE.md §11](DEPLOYMENT_GUIDE.md)); Alertmanager routing tested ([OWNERSHIP.md](OWNERSHIP.md)) | Ops / SRE Lead | **PENDING** |

> **Rule of Operation:** Real student data must **not** be loaded and `RAZORPAY_MODE=live` must **not** be activated until `GL-1` through `GL-7` are marked **SIGNED OFF**.
