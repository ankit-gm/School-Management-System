# Security Controls & Privacy Engineering (`SECURITY.md`)

> [!IMPORTANT]
> **Assurance Status:** This document describes technical controls **implemented in application code, PostgreSQL policies, and tests**. It does **not** certify that any deployed instance is secure or legally compliant. Before loading real student data or switching to production, an **independent penetration test**, **formal legal review** (DPDP Act, 2023 & TRAI SMS DLT), **production deployment hardening** ([docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md)), and all open gates in [DEFERRED_CHECKS.md](DEFERRED_CHECKS.md) must be completed and signed off.

## 1. Standards Baseline

Technical controls are implemented with reference to **OWASP Top 10 (2021)** and **OWASP ASVS Level 2** guidance (verified against code and tests in [docs/OWASP_ASVS_L2_CHECKLIST.md](docs/OWASP_ASVS_L2_CHECKLIST.md); deployment controls and external pentest remain pending):

- **Deny-by-Default Authorization:** Every NestJS route is protected by global `JwtAuthGuard` and `PoliciesGuard`. Routes lacking `@CheckPolicies(...)` fail closed (`403 Forbidden`) unless explicitly marked `@Public()` or `@SkipPolicyCheck()`.
- **Edge Middleware vs. Authoritative API Authorization:** Next.js edge middleware (`apps/web/src/middleware.ts`) checks `sms_access` cookie presence strictly as a **UX optimization** (pre-render redirect avoiding UI flicker) and issues per-request CSP nonces (`script-src 'self' 'nonce-...'`, zero `'unsafe-eval'`). Cryptographic JWT validation, session revocation, CASL RBAC/ABAC checks, and PostgreSQL RLS enforcement inside the NestJS API are always **authoritative**.
- **No Wildcard Admin Bypass:** Even `SUPER_ADMIN` permissions are explicitly enumerated from the database (no CASL `manage all` wildcard). `SUPER_ADMIN` is scoped to system settings, user management, role/permission management, audit logs, and privacy governance—access to `grades` and `students_sensitive` requires explicit grant/break-glass assignment and triggers high-severity audit logs.
- **Database Role Separation & Row-Level Security (RLS):**
  - Migrations run under a dedicated privileged role (`sms_migrator` / DB owner).
  - The runtime API connects as `sms_app`, a **non-owner role without `BYPASSRLS`** (`NOBYPASSRLS`).
  - Every repository query executes inside a transaction setting `SET LOCAL app.user_id` and `SET LOCAL app.role_codes`. Tables with `FORCE ROW LEVEL SECURITY` deny access when session context is missing or does not match policy rules.
- **CSRF & Cookie Attributes:**
  - Access (`sms_access`) and Refresh (`sms_refresh`) cookies set `httpOnly`, `Secure` (when `COOKIE_SECURE=true` behind TLS), and `SameSite=Lax` / `SameSite=Strict`.
  - Mutating endpoints (`POST`, `PUT`, `PATCH`, `DELETE`) enforce **both** strict `Origin`/`Referer` validation against the configured web origin **and** a double-submit CSRF token (`sms_csrf` cookie matched against `X-CSRF-Token` header), except signed external webhooks (e.g., Razorpay) which use cryptographic HMAC verification.
- **Mandatory MFA for Privileged & Financial Roles:**
  - TOTP MFA (`otplib` + encrypted secret + Argon2id-hashed backup codes) is **mandatory** for `SUPER_ADMIN`, `PRINCIPAL`, and `ACCOUNTANT`. Users in these roles without MFA configured receive a restricted setup token only allowing `/auth/mfa/setup` and `/auth/mfa/enable`.
- **Field-Level Encryption at Rest:**
  - `AES-256-GCM` with versioned key IDs (`v1:<kid>:<iv>:<tag>:<ciphertext>`) encrypts `govIdEncrypted`, `medicalNotesEncrypted`, `bankAccountEncrypted`, and `totpSecretEncrypted`.
  - `healthAlert` on `Student` is intentionally limited to non-diagnostic emergency alerts (e.g., severe allergy / EpiPen notice) so teachers can protect student safety without exposing full `medicalNotesEncrypted`.
- **Payment Security (Razorpay):**
  - Webhook endpoint verifies `X-Razorpay-Signature` using `HMAC-SHA256` on the raw request body with `crypto.timingSafeEqual` and enforces idempotency via unique `razorpayEventId` / `razorpayPaymentId` constraints.
- **Immutable Audit Trail:**
  - `audit_logs` revokes `UPDATE` and `DELETE` from `sms_app` at the PostgreSQL privilege level.

### 1.1 Exact Per-Table PostgreSQL Permissions for Every System & Public Context

All **11** internal system / anonymous public contexts run through `PrismaService.withRlsContext` (or the dedicated read-only/public-intake `PublicPrismaService` connection pool for `PUBLIC_CONTENT` and `PUBLIC_INBOX_INTAKE`) under `sms_app` (`NOBYPASSRLS`) and are constrained by PostgreSQL **`AS RESTRICTIVE`** policies (`restrict_sys_select` / `restrict_sys_insert` / `restrict_sys_update` / `restrict_sys_delete`) across **every table in `public`**. No operation outside the table below is allowed for any system or public context (verified by automated "nothing outside the list" E2E tests and static code guardrails proving `app.role_codes` can never be influenced by client input).

| Context (`app.role_codes`) | Table                                                                                                                                                                                                      | `SELECT`            | `INSERT`   | `UPDATE`   | `DELETE`   | Policy / Enforcement Scope                                                                                               |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ---------- | ---------- | ---------- | ------------------------------------------------------------------------------------------------------------------------ |
| `SYSTEM_AUDIT`             | `audit_logs`                                                                                                                                                                                               | **Denied**          | Allowed    | **Denied** | **Denied** | Blind append-only audit write via `AuditService.log()` (`$executeRaw` `INSERT`, zero `SELECT`); reads allowed only for `SUPER_ADMIN`, `PRINCIPAL`, `SYSTEM_PRIVACY`. |
| `SYSTEM_WEBHOOK`           | `payment_webhook_events`                                                                                                                                                                                   | Allowed             | Allowed    | **Denied** | **Denied** | Webhook idempotency events only (`UPDATE`/`DELETE` revoked).                                                             |
| `SYSTEM_WEBHOOK`           | `financial_sequences`                                                                                                                                                                                      | Allowed             | Allowed    | Allowed    | **Denied** | Atomic gapless `RCPT`/`CN` sequence increments.                                                                          |
| `SYSTEM_WEBHOOK`           | `receipts`                                                                                                                                                                                                 | Allowed             | Allowed    | **Denied** | **Denied** | Immutable append-only receipt issuance (`UPDATE`/`DELETE` revoked).                                                      |
| `SYSTEM_WEBHOOK`           | `credit_notes`                                                                                                                                                                                             | Allowed             | Allowed    | **Denied** | **Denied** | Immutable append-only credit notes (`UPDATE`/`DELETE` revoked).                                                          |
| `SYSTEM_WEBHOOK`           | `invoices`                                                                                                                                                                                                 | Allowed             | **Denied** | Allowed    | **Denied** | Credit payment totals/status only.                                                                                       |
| `SYSTEM_WEBHOOK`           | `payments`                                                                                                                                                                                                 | Allowed             | **Denied** | Allowed    | **Denied** | Update status/webhook capture state only.                                                                                |
| `SYSTEM_WEBHOOK`           | `reconciliation_exceptions`                                                                                                                                                                                | Allowed             | Allowed    | **Denied** | **Denied** | Record mismatch exceptions for Accountant review.                                                                        |
| `SYSTEM_PRIVACY`           | `users`, `user_sessions`, `guardians`, `students`, `student_documents`, `admission_applications`, `notifications`, `data_privacy_requests`                                                                 | Allowed             | **Denied** | Allowed    | **Denied** | DSAR Export projection + dual-approved PII anonymization & manifest persistence.                                         |
| `SYSTEM_PRIVACY`           | `parental_consents`                                                                                                                                                                                        | Allowed             | Allowed    | Allowed    | **Denied** | Consent export and withdrawal record maintenance.                                                                        |
| `SYSTEM_PRIVACY`           | `public_news_posts`, `public_gallery_items`, `public_media_assets`                                                                                                                                         | Allowed             | **Denied** | Allowed    | **Denied** | Synchronous minor-unpublish & media disablement on consent withdrawal or DSAR erasure (`public_content_versions` also receives `CONSENT_AUTO_UNPUBLISH` entries via `INSERT` without `RETURNING`). |
| `SYSTEM_PRIVACY`           | `public_gallery_student_tags`, `public_news_student_tags`                                                                                                                                                  | Allowed             | **Denied** | **Denied** | Allowed    | Unlink student tag references during DSAR student erasure.                                                               |
| `SYSTEM_PRIVACY`           | `public_contact_submissions`, `public_career_applications`                                                                                                                                                 | Allowed             | **Denied** | Allowed    | **Denied** | Include/anonymise contact & careers inbox records in DSAR export and erasure workflows.                                  |
| `SYSTEM_PRIVACY`           | `student_guardians`, `attendance_records`, `report_cards`, `invoices`, `payments`, `receipts`, `credit_notes`, `book_loans`, `book_copies`, `books`, `audit_logs`                                          | Allowed             | **Denied** | **Denied** | **Denied** | Read-only export assembly & statutory retention count calculation (`retentionExceptions`).                               |
| `SYSTEM_RETENTION`         | `admission_applications`                                                                                                                                                                                   | Allowed             | **Denied** | **Denied** | Allowed    | Restricted strictly to `status IN ('REJECTED', 'DRAFT')` past retention cutoff.                                          |
| `SYSTEM_RETENTION`         | `announcements`, `notifications`, `public_contact_submissions`, `public_career_applications`                                                                                                               | Allowed             | **Denied** | **Denied** | Allowed    | Purge expired notices/messages and expired contact (180d) / careers (365d) inbox submissions + resume objects.           |
| `SYSTEM_NOTIF_WORKER`      | `notifications`                                                                                                                                                                                            | Allowed             | **Denied** | Allowed    | **Denied** | Queue worker updates `deliveryStatus`/`providerMessageId` only; cannot read or mutate other tables.                      |
| `PUBLIC_ADMISSIONS_INTAKE` | `academic_years`, `grade_levels`                                                                                                                                                                           | Allowed             | **Denied** | **Denied** | **Denied** | FK existence validation for public admissions intake.                                                                    |
| `PUBLIC_ADMISSIONS_INTAKE` | `admission_enquiries`                                                                                                                                                                                      | **Denied**          | Allowed    | **Denied** | **Denied** | Blind `INSERT`-only intake; zero read access to submitted enquiries.                                                     |
| `PUBLIC_STATUS_LOOKUP`     | `admission_enquiries`                                                                                                                                                                                      | Allowed             | **Denied** | **Denied** | **Denied** | Restricted strictly to row matching both `app.lookup_ref` and `app.lookup_contact`.                                      |
| `PUBLIC_CONTENT`           | `public_site_settings`, `public_pages`, `public_news_posts`, `public_events`, `public_notices`, `public_gallery_albums`, `public_gallery_items`, `public_downloads`, `public_staff_directory`, `public_testimonials`, `public_job_postings`, `public_media_assets` | Allowed (Published only) | **Denied** | **Denied** | **Denied** | Dedicated `PublicPrismaService` read pool; restricted strictly to `status = 'PUBLISHED'`, active window, non-deleted, and (for staff/gallery/news) explicit consent. Zero rows & write denial on every other table. |
| `PUBLIC_INBOX_INTAKE`      | `public_contact_submissions`, `public_career_applications`                                                                                                                                                 | **Denied**          | Allowed    | **Denied** | **Denied** | Dedicated `PublicPrismaService` intake; blind `$executeRaw` `INSERT`-only (must never use `RETURNING`), zero read access. |
| `PUBLIC_INBOX_INTAKE`      | `public_job_postings`                                                                                                                                                                                      | Allowed (Published only) | **Denied** | **Denied** | **Denied** | Read-only FK & closing-date validation for careers application intake.                                                   |
| `SYSTEM_CONTENT_SCHEDULER` | `public_site_settings`, `public_pages`, `public_news_posts`, `public_events`, `public_notices`, `public_gallery_albums`, `public_gallery_items`, `public_downloads`, `public_staff_directory`, `public_testimonials`, `public_job_postings` | Allowed             | **Denied** | Allowed    | **Denied** | Scheduled publish/unpublish state transitions; appends immutable `public_content_versions` entries (`INSERT` only).       |
| `SYSTEM_CONTENT_PII_SCAN`  | `students`, `grade_levels`, `class_sections` (direct) / `sms_content_pii_scan_terms()` | **Denied (0 direct rows)** / Names & class labels via 0-arg helper | **Denied** | **Denied** | **Denied** | Zero-arg `SECURITY DEFINER` function (`search_path = public, pg_temp`, `EXECUTE` strictly to `sms_app`) returns only `{ kind, label }` student names and class labels for publish-time text scanning; direct queries against `students`/`grade_levels`/`class_sections`/portal tables yield `0` rows. |
| **Any context**            | **All unlisted tables** (`roles`, `permissions`, `role_permissions`, `school_settings`, `staff_profiles`, `fee_structures`, `fee_items`, `fee_adjustment_requests`, `exam_results`, `library_fines`, etc.) | **Denied (0 rows)** | **Denied** | **Denied** | **Denied** | Enforced by table-level `AS RESTRICTIVE` policies on every `public` table (`_prisma_migrations` revoked from `sms_app`). |

> **Public-Schema `FORCE ROW LEVEL SECURITY` Invariant & Allowlist:** Automated tests query `pg_catalog.pg_class` and fail CI if **any** table in `public` lacks `relrowsecurity = true` and `relforcerowsecurity = true`, except the explicit allowlist `['_prisma_migrations']` (whose access is completely revoked from `sms_app`).

#### 1.1.1 Complete 73-Table Inventory: Domain-Scoped Tables vs. Broader Catalog Policies

All **46** domain tables with fine-grained row/role RLS (`admission_applications`, `admission_documents`, `admission_enquiries`, `attendance_records`, `attendance_sessions`, `audit_logs`, `book_loans`, `credit_notes`, `data_privacy_requests`, `exam_results`, `fee_adjustment_requests`, `financial_sequences`, `guardians`, `invoices`, `library_fines`, `notification_preferences`, `parental_consents`, `payment_webhook_events`, `payments`, `public_career_applications`, `public_contact_submissions`, `public_content_versions`, `public_downloads`, `public_events`, `public_gallery_albums`, `public_gallery_items`, `public_gallery_student_tags`, `public_job_postings`, `public_media_assets`, `public_news_posts`, `public_news_student_tags`, `public_notices`, `public_pages`, `public_site_settings`, `public_staff_directory`, `public_testimonials`, `receipts`, `reconciliation_exceptions`, `report_cards`, `report_export_jobs`, `school_settings`, `staff_profiles`, `student_documents`, `student_guardians`, `students`, `timetable_slots`, `timetable_substitutions` — 47 tables including `_prisma_migrations` revoked from `sms_app`) enforce strict per-role/relationship scoping at the database layer. Every table in `public` (except `_prisma_migrations`) enforces `FORCE ROW LEVEL SECURITY`.

The remaining **26** `public` tables still carry intentionally broader DB-level policies (`NOT SYSTEM_WEBHOOK` + `restrict_sys_*` or staff-superset policies), where fine-grained authorization is enforced at the NestJS API / CASL layer:

| Group | Tables | DB Policy Scope | API Authorization / Compensating Control |
| --- | --- | --- | --- |
| Auth / RBAC / Session Bootstrap (`7`) | `users`, `user_roles`, `user_sessions`, `roles`, `permissions`, `role_permissions`, `user_invite_tokens` | `NOT SYSTEM_WEBHOOK` + `restrict_sys_*` (`user_invite_tokens` omits `sms_current_user_id() IS NOT NULL` for public invite redemption) | Required before `JwtAuthGuard` resolves `app.role_codes`. API restricts management/listing to `SUPER_ADMIN`, `PRINCIPAL`, or `OWN` (`auth.service.ts` / `roles.controller.ts`), hashed tokens only. |
| Academic & Fee Reference Catalogs (`11`) | `academic_years`, `terms`, `grade_levels`, `grade_scales`, `class_sections`, `class_subject_teachers`, `subjects`, `exams`, `exam_subjects`, `fee_structures`, `fee_items` | Authenticated / non-webhook read+write (`NOT SYSTEM_WEBHOOK`) + `restrict_sys_*` | Read shared across portal roles for dropdown/FK resolution; API restricts mutations strictly to `PRINCIPAL`, `ACADEMIC_COORDINATOR`, or `ACCOUNTANT` via `PoliciesGuard`. |
| Child / Join Tables (`2`) | `student_enrollments`, `invoice_line_items` | `NOT SYSTEM_WEBHOOK` + `restrict_sys_*` rather than parent FK scoping matching `students` / `invoices` | API only exposes these via parent `students` and `fees` services which enforce teacher-class, parent-child, and own-student ABAC scoping. |
| Directory / Library Catalog / Notification Queue (`4`) | `books`, `book_copies`, `teacher_directory`, `notifications` | `books`, `book_copies`, `teacher_directory`: writes scoped (`LIBRARIAN`/`PRINCIPAL` or `SUPER_ADMIN`/`PRINCIPAL`), `SELECT` open to authenticated non-webhook users. `notifications`: `INSERT` open to authenticated non-webhook users (`SELECT`/`UPDATE` own-recipient only). | `teacher_directory` has no parent/student list API; library catalog API restricts read to `LIBRARY_CATALOG` roles; `notifications` cross-recipient `INSERT` supports billing/attendance alerts. |
| Coarse Staff Policies (`4` overlaps above noted for API ABAC depth) | `announcements`, `admission_applications`, `invoices`, `payments` | DB allows a named staff role superset across reads/writes | API enforces stricter ABAC & workflow gates (`announcements`: Principal approval + Teacher `OWN_CLASSES`; `admission_applications`: Admissions create-only; `invoices`/`payments`: Maker-Checker thresholds). |

### 1.2 Trust-Proxy Deployment Assumption & Startup Fail-Closed Guard

- **Trust-Proxy Assumption (`app.set('trust proxy', 1)`):** The API expects exactly **one** trusted TLS-terminating reverse proxy / load balancer (e.g., AWS ALB, Cloudflare, Nginx) in front of the NestJS process that overwrites/prepends the true client IP into `X-Forwarded-For`. Never expose the NestJS port directly to untrusted clients with `trust proxy` enabled, and adjust the hop count only if your production topology places multiple trusted L7 proxies in series.
- **Production Fail-Closed Startup Checks (`ProductionSecurityGuard`):** When `NODE_ENV=production`, the API refuses boot (`OnModuleInit` + `assertProductionSecurityConfig`) if `CAPTCHA_PROVIDER=builtin_hmac`, `CLAMAV_HOST` is unset (malware scanner stub), `SMTP_HOST` points to localhost/Mailpit, or `RAZORPAY_MODE=test` / `rzp_test_*` keys are active. `MalwareScannerService` also fails closed (`503 Service Unavailable`) if ClamAV is unreachable in production.

---

## 2. Digital Personal Data Protection Act, 2023 (India) — Technical Safeguards (Pending Legal Review)

Schools processing student and staff personal data in India act as **Data Fiduciaries** under the **DPDP Act, 2023**. Children under 18 require heightened safeguards under **Section 9**:

1. **Verifiable Parental Consent (`parental_consents`):**
   - Before processing personal data of a minor student, the system records verifiable consent from the linked parent/legal guardian (`guardianId`, `studentId`, `purpose`, `consentVersion`, `status` [`GRANTED` | `WITHDRAWN`], `verifiedMethod`, `verifiedAt`, `ipAddress`, `withdrawnAt`).
   - Admissions onboarding and student profile activation track active consent; withdrawing consent triggers restricted processing / erasure workflows.
2. **Purpose Limitation & Data Minimization:**
   - Sensitive identifiers (Aadhaar/government IDs, full medical notes) are stored encrypted in `students_sensitive` and excluded from general directory/teacher/accountant/librarian views.
   - Teachers receive only the limited `healthAlert` safety flag for their assigned classes.
3. **No Behavioral Tracking or Targeted Advertising:**
   - The platform performs zero behavioral profiling, ad tracking, or third-party marketing analytics on student data (DPDP Act Section 9(3)).
4. **Data Principal Rights (Access, Correction, Erasure, Grievance Redressal):**
   - `data_privacy_requests` supports verifiable DSAR **Export** (machine-readable JSON/ZIP via BullMQ) and **Erasure/Anonymization** (scrubs PII and revokes active sessions while preserving statutory accounting ledgers under anonymized IDs).
   - School Grievance Officer / DPO contact details are configurable in `school_settings` and exposed in the privacy notice UI.
5. **Security Safeguards & Breach Logging:**
   - Encryption at rest, RLS isolation, Argon2id hashing, token reuse detection, and immutable `audit_logs` provide technical safeguards; any detected token reuse or unauthorized access attempt generates a traceable security incident record.

### 2.1 India TRAI / SMS DLT Integration Requirements (Pending DLT Registration & Legal Review)

Any SMS notification sent to Indian mobile numbers in production must satisfy the Telecom Commercial Communications Customer Preference Regulations (**TCCCPR, 2018**) / **TRAI DLT** framework:

1. **Principal Entity (PE) & Sender ID (Header) Registration:** Register the school as a Principal Entity on an approved telecom DLT portal and obtain approved 6-character alphanumeric Headers for transactional/service alerts (e.g., attendance, fee receipts, emergency notices).
2. **Pre-Approved DLT Content Templates:** Every automated SMS must map strictly to an approved DLT `template_id` and `entity_id`. Dynamic values (`{#var#}`) must be substituted exclusively through `@sms/shared`'s HTML/control-char escaped template renderer and stay within DLT character bounds; unapproved free-text SMS is prohibited.
3. **PE-TM Chain Binding & Consent Scrubbing:** Register telemarketer chain IDs on DLT and honor explicit consent preferences before sending `Service Explicit` vs `Service Implicit` alerts.
4. **Data Minimization & Sandbox Default:** In local/test environments (`NODE_ENV !== 'production'`), the platform routes emails to local Mailpit (`localhost:1025`) / test sandbox buffers and routes SMS strictly to `SANDBOX_SMS` without external paid gateways. Neither Pino HTTP logs nor `audit_logs` ever store SMS bodies or recipient phone numbers.

---

## 3. Production / Going Live Checklist

Before switching any environment to production or enabling live Razorpay payments (`rzp_live_*`), complete and record sign-off for **every item** below:

1. **Secrets Manager (No Plaintext `.env` on Hosts):**
   - Store `JWT_ACCESS_SECRET`, `CSRF_SECRET`, `ENCRYPTION_KEYS_JSON`, `BLIND_INDEX_HMAC_SECRET`, `DATABASE_URL`, `REDIS_URL`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` in a managed secrets store (AWS Secrets Manager, GCP Secret Manager, or HashiCorp Vault) with IAM least-privilege access and key-rotation policies.
   - Ensure `RAZORPAY_WEBHOOK_SECRET` is cryptographically distinct from `RAZORPAY_KEY_SECRET`.
2. **Database & Runtime Hardening:**
   - Verify `NODE_ENV=production` (blocks demo `seed.ts` execution and disables Swagger UI).
   - Verify `COOKIE_SECURE=true` behind HTTPS/TLS 1.2+ termination and strict `WEB_ORIGIN`.
   - Verify runtime API connects as `sms_app` (`NOSUPERUSER NOBYPASSRLS`) and `FORCE ROW LEVEL SECURITY` + `audit_logs` / `receipts` / `credit_notes` privilege revocations are active.
   - Run a verified encrypted backup + restore drill (`docs/BACKUP_RESTORE.md`).
3. **Separate Security & Finance Review:**
   - Independent security review confirming OWASP ASVS Level 2 controls, MFA enforcement (`SUPER_ADMIN`, `PRINCIPAL`, `ACCOUNTANT`), rate limiting in Redis, and zero card/PII logging.
   - Finance team verification of Maker-Checker threshold (`MAKER_CHECKER_THRESHOLD_INR` in `school_settings`), reconciliation exception queue alerts, and gapless FY receipt/credit-note numbering in test mode.
4. **Explicit Production Approval Gate:**
   - Obtain written/explicit approval from the Project Owner / Security Lead before updating `RAZORPAY_MODE` or deploying live `rzp_live_*` credentials.

---

## 4. Responsible Vulnerability Reporting

Do not open public issues for security vulnerabilities. Report issues privately to the system administrator / security contact configured for your deployment with reproduction steps and impact scope.

---

## 5. Email Authentication (SPF / DKIM / DMARC) & Communications Hardening

- **SPF (Sender Policy Framework):** Publish an explicit `v=spf1` TXT record authorizing only the production transactional mail relay IP/provider (e.g., `-all` hard fail in production) so spoofed school-domain emails are rejected.
- **DKIM (DomainKeys Identified Mail):** Configure 2048-bit RSA DKIM signing (`s=sms2026._domainkey`) on the transactional MTA for all outgoing notifications, fee receipts, and invite links, rotating keys annually.
- **DMARC:** Enforce `v=DMARC1; p=quarantine; rua=mailto:dmarc-reports@school.example` moving to `p=reject` once mail stream alignment (`SPF` + `DKIM` `adkim=s`) is verified in staging.
- **Header Injection & Template Safety:** All subject lines and recipient addresses reject `\r`, `\n`, and `\0` (`containsCrLfOrNull` + `MailTransportService`), and template variables are HTML-escaped in both subjects and bodies (`renderSafeTemplate`).
- **Recipient Opt-Out & Teacher-to-Guardian Default:** Non-essential `GENERAL`/`ACADEMIC` emails/SMS honor `notification_preferences`; `FEE_MANDATORY`, `SAFETY_MANDATORY`, and `PRINCIPAL`-only audited `EMERGENCY` broadcasts always deliver. Teachers addressing `STUDENT` audiences route to linked Guardians by default unless `TEACHER_DIRECT_STUDENT_MESSAGING_ENABLED` is explicitly enabled.

---

- **Wiki Repository Secret Scanning (`gitleaks`):** Because GitHub hosts repository wikis in a separate `.wiki.git` repository that main-repo `.github/workflows/ci.yml` does not check out automatically, scan cloned wiki changes locally before every push (`gitleaks git . -v --redact` against the cloned wiki working tree) and store zero credentials, default demo passwords, TOTP secrets, or internal tunnel targets in wiki pages.

## 6. Data Retention, Backup Replay & Breach-Response Runbook (Design Controls)

- **Multi-Store Retention Windows:**
  - **PostgreSQL Operational Tables & Encrypted Backups (`pg_dump` / PITR):** Backups retain encrypted daily snapshots for `35` days (`docs/BACKUP_RESTORE.md`).
  - **Private S3 Document & Export Buckets (`sms-documents`):** Admissions & DSAR uploads enforce full raster image re-encoding via `sharp` (destroying EXIF/XMP/thumbnails) and attachment-only presigned URLs (`ResponseContentDisposition: attachment`). Ephemeral DSAR/Report export objects expire after `300s` URL TTL + S3 lifecycle purge (`7 days`). Statutory fee receipts/invoices remain retained under tax law.
  - **Redis Ephemeral Store:** No long-lived PII stored at rest; keys strictly carry short TTLs (OTPs `300s`, verified consent tokens `1800s`, rate limits `60s–3600s`, refresh sessions `7d`).
  - **Structured Pino Logs & Audit Trail:** Message bodies, phone numbers, tokens, raw cards, and government IDs are redacted/omitted (`[REDACTED]`); application logs roll on `90–365` days, while immutable `audit_logs` preserve security & financial accountability.
- **Automated Retention (`BullMQ` `privacy-retention` + `POST /privacy/retention/run`):**
  - `POST /privacy/retention/run` and the scheduled worker default strictly to `dryRun: true`. Destructive cleanup (`REJECTED`/`DRAFT` abandoned applications > `90` days and expired announcements/notifications) requires explicit `dryRun: false` **and** `confirmExecution: true` with an authenticated approver recorded in `audit_logs`.
- **DSAR Export & Dual-Approved Erasure (`PRIVACY_DSAR`):**
  - Requires password/TOTP identity re-verification (`POST /privacy/dsar/:id/verify-identity`) and is rate-limited (`5/hour`). Exports are strictly subject-scoped, `300s`-expiring, and **single-use** (`exportDownloadedAt` atomic lock).
  - Erasure requires a first reviewer (`APPROVE_ERASURE`), a legal-hold check (`students.legalHold`), a configurable grace period (`ERASURE_GRACE_PERIOD_DAYS=14`), and a **second distinct approver** (`COMPLETE`, Maker != Checker). Execution writes a structured `anonymisationManifest` and preserves statutory accounting ledgers (`retentionExceptions`).
- **Post-Restore Erasure Re-Application Protocol:**
  1. **Quarantine Restore Target:** Bring restored PostgreSQL snapshot up offline without public ingress or active `sms-api` traffic.
  2. **Replay Completed Erasure Manifest Ledger:** Extract all `data_privacy_requests` (`type = 'ERASURE'`, `status = 'COMPLETED'`, `anonymisationManifest`) completed _since the backup timestamp_ (stored in the append-only erasure ledger / external audit archive) and re-execute transactional anonymization (`SYSTEM_PRIVACY`) + S3 object deletions before unblocking traffic.
  3. **Verify & Sign Off:** Confirm scrubbed PII fields remain null/`Anonymized` and log `POST_RESTORE_ERASURE_REAPPLIED` in `audit_logs`.
- **Breach-Response Runbook ([docs/OPERATIONS_RUNBOOK.md §5](docs/OPERATIONS_RUNBOOK.md#5-incident--breach-response-runbook)):**
  1. **Contain (`0–60m`):** Rotate compromised secrets (`JWT_ACCESS_SECRET`, `CSRF_SECRET`, `RAZORPAY_WEBHOOK_SECRET`), revoke active sessions in `user_sessions` and Redis, and pause affected BullMQ queues if abuse is suspected.
  2. **Preserve & Investigate (`1–6h`):** Snapshot immutable `audit_logs`, Pino logs (redacted PII), `reconciliation_exceptions`, and `payment_webhook_events`, and quantify affected Data Principals and fields.
  3. **Notify (`[LEGAL REVIEW PLACEHOLDER]`):** Notify CERT-In, the Data Protection Board of India (DPDP Act, 2023), and affected parents/guardians/staff in accordance with statutory timelines approved by legal counsel prior to go-live (`[LEGAL REVIEW PLACEHOLDER — see docs/OPERATIONS_RUNBOOK.md §5.4]`).
  4. **Remediate & Close:** Patch root cause, add regression test coverage, replay `reapply-erasure-manifest.ts` if restoring from backup, and require `PRINCIPAL` + Security Lead sign-off before closure.
