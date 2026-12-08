# Security Architecture & Compliance (`SECURITY.md`)

## 1. Standards Baseline

This system is engineered to meet **OWASP Top 10 (2021)** and **OWASP ASVS Level 2** controls:

- **Deny-by-Default Authorization:** Every NestJS route is protected by global `JwtAuthGuard` and `PoliciesGuard`. Routes lacking `@CheckPolicies(...)` fail closed (`403 Forbidden`) unless explicitly marked `@Public()` or `@SkipPolicyCheck()`.
- **No Wildcard Admin Bypass:** Even `SUPER_ADMIN` permissions are explicitly enumerated from the database (no CASL `manage all` wildcard). `SUPER_ADMIN` is scoped to system settings, user management, role/permission management, audit logs, and privacy governance—access to `grades` and `students_sensitive` requires explicit grant/break-glass assignment and triggers high-severity audit logs.
- **Database Role Separation & Row-Level Security (RLS):**
  - Migrations run under a dedicated privileged role (`sms_migrator` / DB owner).
  - The runtime API connects as `sms_app`, a **non-owner role without `BYPASSRLS`** (`NOBYPASSRLS`).
  - Every repository query executes inside a transaction setting `SET LOCAL app.user_id` and `SET LOCAL app.role_codes`. Tables with `FORCE ROW LEVEL SECURITY` deny access when session context is missing or does not match policy rules.
- **CSRF & Cookie Security:**
  - Access (`sms_access`) and Refresh (`sms_refresh`) cookies use `httpOnly`, `Secure` (in production/HTTPS), and `SameSite=Lax` / `SameSite=Strict`.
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

### 1.1 Exact `SYSTEM_WEBHOOK` Per-Table PostgreSQL Permissions

When handling verified Razorpay webhooks or running stale-order reconciliation, transactions execute with session context `app.user_id = 00000000-0000-0000-0000-000000000000` and `app.role_codes = SYSTEM_WEBHOOK` under `sms_app` (`NOBYPASSRLS`). **No other table in the database is readable or writable under `SYSTEM_WEBHOOK`** (`FORCE ROW LEVEL SECURITY` blocks all operations outside this table).

| Table | `SELECT` | `INSERT` | `UPDATE` | `DELETE` | Enforcement Mechanism |
| --- | --- | --- | --- | --- | --- |
| `payment_webhook_events` | Allowed | Allowed | **Denied** | **Denied** | `FORCE ROW LEVEL SECURITY` (`ACCOUNTANT`/`PRINCIPAL`/`SYSTEM_WEBHOOK` select; `ACCOUNTANT`/`SYSTEM_WEBHOOK` insert) + `REVOKE UPDATE, DELETE` from `sms_app`. |
| `financial_sequences` | Allowed | Allowed | Allowed | **Denied** | `FORCE ROW LEVEL SECURITY` (`SELECT`/`INSERT`/`UPDATE` for `ACCOUNTANT`/`PRINCIPAL`/`SYSTEM_WEBHOOK`; `DELETE` revoked/omitted) + `REVOKE DELETE` from `sms_app`. |
| `receipts` | Allowed | Allowed | **Denied** | **Denied** | `FORCE ROW LEVEL SECURITY` (`receipts_select_policy` + `receipts_insert_policy` `FOR INSERT`) + `REVOKE UPDATE, DELETE` from `sms_app`. |
| `credit_notes` | Allowed | Allowed | **Denied** | **Denied** | `FORCE ROW LEVEL SECURITY` (`credit_notes_select_policy` + `credit_notes_insert_policy` `FOR INSERT`) + `REVOKE UPDATE, DELETE` from `sms_app`. |
| `invoices` | Allowed | **Denied** | Allowed | **Denied** | `FORCE ROW LEVEL SECURITY` (`invoices_select_policy` + `invoices_update_policy`; `INSERT`/`DELETE` restricted to `ACCOUNTANT`). |
| `payments` | Allowed | **Denied** | Allowed | **Denied** | `FORCE ROW LEVEL SECURITY` (`payments_select_policy` + `payments_update_policy`; `INSERT`/`DELETE` restricted to `ACCOUNTANT`/`PARENT`). |
| `reconciliation_exceptions` | Allowed | Allowed | **Denied** | **Denied** | `FORCE ROW LEVEL SECURITY` (`reconciliation_exceptions_select_policy` + `reconciliation_exceptions_insert_policy`; `UPDATE` restricted to `ACCOUNTANT`/`PRINCIPAL`; `DELETE` denied). |
| **All other tables** (`students`, `guardians`, `users`, `staff_profiles`, `attendance_*`, `exam_*`, `report_cards`, `fee_structures`, `fee_items`, `invoice_line_items`, `fee_adjustment_requests`, `school_settings`, `audit_logs`, etc.) | **Denied (0 rows)** | **Denied** | **Denied** | **Denied** | `FORCE ROW LEVEL SECURITY` excluding `SYSTEM_WEBHOOK` on every table in `public` (and `_prisma_migrations` revoked from `sms_app`). |

> **Public-Schema `FORCE ROW LEVEL SECURITY` Invariant & Allowlist:** Automated tests query `pg_catalog.pg_class` and fail CI if **any** table in `public` lacks `relrowsecurity = true` and `relforcerowsecurity = true`, except the explicit allowlist `['_prisma_migrations']` (whose access is completely revoked from `sms_app`).

---

## 2. Digital Personal Data Protection Act, 2023 (India) — Compliance Note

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

### 2.1 India TRAI / SMS DLT Compliance Requirements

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

## 6. Data Retention & Breach-Response Runbook (DPDP Act, India)

- **Automated Retention (`BullMQ` `privacy-retention` + `POST /privacy/retention/run`):**
  - `REJECTED` and `DRAFT` abandoned admission applications are automatically purged after `REJECTED_APPLICATION_RETENTION_DAYS` (default `90` days) under `SYSTEM_RETENTION`.
  - Expired `announcements` and `notifications` (`expiresAt <= now()`, default `MESSAGE_RETENTION_DAYS=180`) are purged automatically.
- **DSAR Export & Anonymization (`PRIVACY_DSAR`):**
  - All DSAR requests require password/TOTP identity re-verification (`POST /privacy/dsar/:id/verify-identity`) before execution.
  - Exports deliver via short-lived (`300s`) pre-signed `Content-Disposition: attachment` S3 URLs.
  - Erasure anonymizes personal identifiers (`students`, `guardians`, `users`, documents, notifications) while preserving statutory financial (`invoices`, `payments`, `receipts`, `credit_notes`) and `audit_logs` records documented in `retentionExceptions`.
- **Breach-Response Runbook:**
  1. **Contain (0–1h):** Rotate compromised secrets (`JWT_ACCESS_SECRET`, `COOKIE_SIGNING_SECRET`, `WEBHOOK_SECRET`), revoke all active sessions in `user_sessions` and Redis, and pause outbound queues if messaging abuse is suspected.
  2. **Preserve & Investigate (1–6h):** Export tamper-evident `audit_logs`, inspect PostgreSQL RLS access logs and `reconciliation_exceptions`, and identify affected data principals and categories.
  3. **Notify (<= 72h per DPDP Act / Cert-In):** Notify the Data Protection Board of India and affected parents/guardians/staff with clear factual scope, mitigation taken, and protective guidance; log notification completion in the incident record.
  4. **Remediate & Close:** Patch root cause, add regression E2E test, and require `PRINCIPAL` + `SUPER_ADMIN` sign-off before lifting incident lock.
