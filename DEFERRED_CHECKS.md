# Deferred Release & Infrastructure Checks (`DEFERRED_CHECKS.md`)

> **Blocking Policy:** None of the gates below may be waived or skipped before **Phase 4 (Security Review & Deployment)** or before loading **any real student/staff/guardian PII**. Local Postgres/Redis verification covers code correctness only during module development.

| Gate ID | Gate | Status | Owner | Blocking Scope | Verification Notes |
| --- | --- | --- | --- | --- | --- |
| **DC-1** | **Docker Containerized Suite** | `OPEN` | User / Agent | Before Phase 4 & real data | Install Docker locally, start `docker compose up`, run `prisma migrate deploy` + full workspace `lint`, `typecheck`, `build`, and `test` inside containers. |
| **DC-2** | **GitHub Actions CI Green** | `OPEN` | User / Agent | Before Phase 4 & real data | Push repository to GitHub remote and confirm `.github/workflows/ci.yml` passes cleanly on a clean runner (`lint`, `typecheck`, `test`, `build`, `pnpm audit`). |
| **DC-3** | **Pre-Push Secret Scan (`gitleaks`)** | `OPEN` | User / Agent | Before first `git push` | Run `gitleaks detect --source . --verbose` across full git history prior to pushing to GitHub; confirm zero leaks (no live keys, `.env`, or credentials). |
| **DC-4** | **GitHub Repository Controls** | `OPEN` | User | Before Phase 4 & real data | Enable GitHub Secret Scanning + Push Protection, Dependabot alerts & security updates, and branch protection rules on `main` requiring PR review and green CI status checks. |

---

## Live Checklist Tracking Log

- **2026-12-07:** Initialized `DEFERRED_CHECKS.md`. All 4 gates (`DC-1`..`DC-4`) remain **OPEN**; local development continues against local PostgreSQL 16 and Redis 7 without live Razorpay keys or real student data.
- **2026-12-07:** Completed `SYSTEM_WEBHOOK` strict table isolation test + `academics/timetable` and `staff` modules verified on local PostgreSQL/Redis (`DC-1`..`DC-4` still **OPEN**).
- **2026-12-08:** Completed Academics/Staff follow-ups 1–7 (`FORCE ROW LEVEL SECURITY` CI check, staff offboarding token revocation, CSV formula sanitization, invite links + forced MFA, salary audit logs, timetable room-clash/substitution/year-lock, `TeacherDirectory` display-name-only sync) + **Admissions** and **Communications** modules verified locally (`DC-1`..`DC-4` remain **OPEN**).
- **2026-12-08 (later):** Completed Admissions/Invite follow-ups 1–7, Communications follow-ups 8–12, **Privacy** (`DSAR`, consent withdrawal, retention), and **Library** (catalog, circulation, fee-routed fines) verified locally against PostgreSQL 16 + Redis 7 (`DC-1`..`DC-4` remain **OPEN**).
- **2026-12-08 (final Phase 3 module):** Completed Privacy/Library/Admissions/System-Context follow-ups (1–4) + **Reports** module (caller-RLS fixed catalog, `<5` small-group suppression, sanitized/expiring async CSV exports, indexes + volume benchmark) verified locally with test coverage reporting (`DC-1`..`DC-4` remain **OPEN** — Phase 4 will NOT start until you confirm closure).
