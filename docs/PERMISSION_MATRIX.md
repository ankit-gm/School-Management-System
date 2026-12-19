# RBAC + ABAC Permission Matrix

## 1. Enforcement Model (Deny by Default)

1. **Data-Driven Permissions:** Every permission is stored in PostgreSQL as `(resource, action, scope)` and attached to roles via `role_permissions`.
2. **Deny by Default:** If no matching `RolePermission` grants `(resource, action)` for the user's assigned roles, access is **denied (`403 Forbidden`)**. Every NestJS route requires `@CheckPolicies(...)` (or explicit `@Public()` / `@SkipPolicyCheck()`).
3. **Attribute-Based Scoping (`scope`):**
   - `ALL` — School-wide access across all records.
   - `OWN_CLASSES` — Teacher access limited to `ClassSection`s where `classTeacherId == staffProfileId` OR `ClassSubjectTeacher` matches `(classSectionId, subjectId, staffProfileId)`.
   - `OWN_CHILDREN` — Parent access limited to `Student`s linked via `StudentGuardian`.
   - `OWN` — Self-service access limited to the actor's own user/student/staff/loan/notification records.
4. **Super Admin Scope & Privilege-Escalation Guardrails:**
   - **Restricted by Default:** `SUPER_ADMIN` is restricted to system settings, user accounts, roles/permissions, audit logs, and privacy governance. `SUPER_ADMIN` does **not** hold default access to `grades` or `students_sensitive` (and CASL never uses a `manage all` wildcard).
   - Any explicit grant or break-glass access by `SUPER_ADMIN` to `grades` or `students_sensitive` must be explicitly assigned and **always emits a high-severity audit log** (`SENSITIVE_DATA_ACCESS` / `GRADE_DATA_ACCESS`).
   - Built-in `SUPER_ADMIN` role retains non-removable baseline `roles_permissions:manage`, `users:manage`, and `school_settings:manage` invariants so an admin cannot accidentally lock out the platform.
   - Users cannot assign a role broader than their own permissions, and every role/permission change is written to `audit_logs` and invalidates affected users' cached abilities in Redis.

---

## 2. Role Codes

| # | Role Code | Display Name | MFA Policy |
| --- | --- | --- | --- |
| 1 | `SUPER_ADMIN` | Super Admin | **Mandatory** |
| 2 | `PRINCIPAL` | Principal / Administrator | **Mandatory** |
| 3 | `ACADEMIC_COORDINATOR` | Academic Coordinator | Optional |
| 4 | `TEACHER` | Teacher | Optional |
| 5 | `ACCOUNTANT` | Accountant | **Mandatory** |
| 6 | `ADMISSIONS` | Admissions / Front Office | Optional |
| 7 | `LIBRARIAN` | Librarian | Optional |
| 8 | `PARENT` | Parent | Optional |
| 9 | `STUDENT` | Student | Optional |
| 10 | `CONTENT_EDITOR` | Content Editor | **Mandatory** |

---

## 3. Resource × Action Permission Matrix

**Legend:** `C` = Create, `R` = Read, `U` = Update, `D` = Delete (soft delete), `E` = Export, `P` = Publish (`content:publish`), `M` = Manage (full/approve/rollback/assign).  
Scope suffixes: `(all)` = `ALL`, `(cls)` = `OWN_CLASSES`, `(ch)` = `OWN_CHILDREN`, `(own)` = `OWN`, `—` = Denied.

| Resource | Super Admin | Principal | Academic Coord | Teacher | Accountant | Admissions | Librarian | Content Editor | Parent | Student |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `school_settings` | C,R,U,M (all) | R,U (all) | R (all) | R (all) | R (all) | R (all) | R (all) | R (all) | — | — |
| `users` | C,R,U,D,M (all) | R,U (all) | R (all) | R (own) | R (own) | R (own) | R (own) | R (own) | R (own) | R (own) |
| `roles_permissions` | C,R,U,D,M (all) | R (all) | — | — | — | — | — | — | — | — |
| `academic_setup` (years/terms/classes/subjects) | R (all) | C,R,U,D,M (all) | C,R,U,M (all) | R (all) | R (all) | R (all) | R (all) | R (all) | R (ch) | R (own) |
| `timetable` | — | C,R,U,D,M (all) | C,R,U,D,M (all) | R (all) | — | R (all) | — | — | R (ch) | R (own) |
| `admissions` (enquiries & applications) | — | R,U,M,A (all) | R (all) | — | R (all) | C,R,U,M (all) | — | — | — | — |
| `students` (profile, enrollments, `healthAlert`) | R (all: directory) | C,R,U,D,E,M (all) | R,U (all) | R (cls: incl. `healthAlert`) | R (all: basic) | C,R,U (all) | R (all: basic) | — *(explicit consent-tag check only via API)* | R (ch) | R (own) |
| `students_sensitive` (govt ID, medical notes, docs) | — *(explicit + audit)* | R,U (all) | — | — | — | C,R,U (all) | — | — | R (ch) | R (own) |
| `staff` (profiles & HR/bank PII) | C,R,U,D,E (all) | C,R,U,E (all) | R (all: non-PII) | R (own) | R (all: payroll) | — | R (own) | R (own) | — | — |
| `attendance` | — | R,U,E (all) | R,E (all) | C,R,U (cls) | — | — | — | — | R (ch) | R (own) |
| `assignments` & `remarks` | — | R (all) | R,U (all) | C,R,U,D (cls) | — | — | — | — | R (ch) | R,U (own submit) |
| `exams` (definitions & schedule) | — | C,R,U,M (all) | C,R,U,D,M (all) | R (all) | — | — | — | — | R (ch) | R (own) |
| `grades` (marks & report cards) | — *(explicit + audit)* | R,U,E,M (all) | R,U,E,M (all) | C,R,U (cls) | — | — | — | — | R,E (ch: published) | R,E (own: published) |
| `fee_structures` | — | R,U (all) | — | — | C,R,U,D (all) | R (all) | — | — | R (ch) | R (own) |
| `invoices_payments` (billing, Razorpay, receipts) | — | R,E (all) | — | — | C,R,U,E,M (all) | R (all) | — | — | R,C-pay (ch) | R (own) |
| `library_catalog` (books & copies) | — | R (all) | R (all) | R (all) | — | — | C,R,U,D (all) | — | R (all) | R (all) |
| `library_circulation` (loans & fines) | — | R (all) | — | R (own) | R (all: fines) | — | C,R,U,M (all) | — | R (ch) | R (own) |
| `announcements` | C,R,U,D,M (all) | C,R,U,D,M (all) | C,R,U (all) | C,R (cls) | C,R (all: fees) | C,R (all) | C,R (all) | — | R (ch/all) | R (own/all) |
| `content` (website pages, news, events, notices, gallery, downloads, staff dir, testimonials, careers, site settings) | C,R,U,P,D,M (all) | C,R,U,P,D,M (all) | — | — | — | — | — | C,R,U (all: draft & submit only) | — | — |
| `public_inbox` (contact submissions & career applications) | R,M (all) | R,U,D,M (all) | — | — | — | R,U (all: careers triage) | — | — | — | — |
| `reports_analytics` | R,E (system) | R,E (all) | R,E (academic) | R (cls) | R,E (finance) | R,E (admissions) | R,E (library) | — | — | — |
| `audit_logs` | R,E (all) | R (all) | — | — | — | — | — | — | — | — |
| `privacy_dsar` (export / erasure / consent) | C,R,M (all) | R,M (all) | — | C,R (own) | C,R (own) | C,R (own) | C,R (own) | C,R (own) | C,R (own/ch) | C,R (own) |

> **Note on `students:read` for Accountant & Librarian:** They receive non-sensitive directory fields (`id`, `admissionNumber`, `firstName`, `lastName`, `classSection`) required to issue invoices or books, enforced via explicit DTO projections and `students_sensitive` separation.
> **Note on `healthAlert`:** Teachers assigned to a student's class (`OWN_CLASSES`) receive the limited `healthAlert` safety notice without accessing `medicalNotesEncrypted` or `govIdEncrypted`.
> **Note on `SUPER_ADMIN`:** Denied `grades` and `students_sensitive` by default; if explicitly granted via role update, every read/write emits a mandatory high-severity audit entry.
> **Note on Parent/Student grades:** Only `ReportCard` / `ExamResult` records whose parent `Exam.publishedAt` is non-null are visible to `PARENT` and `STUDENT` scopes.
> **Note on `timetable`:** `PARENT` (`OWN_CHILDREN`) and `STUDENT` (`OWN`) can query only slots matching their own active `StudentEnrollment.classSectionId` (enforced via `FORCE ROW LEVEL SECURITY` + explicit cross-class `403 Forbidden`); non-sensitive teacher names resolve via `sms_public_teacher_names` without exposing `staff_profiles`.
> **Note on `staff`:** `TEACHER` and `LIBRARIAN` hold `OWN` scope (`GET /staff` returns only their own profile); `ACADEMIC_COORDINATOR` reads non-PII staff directory fields only and is denied `GET /staff/:id/sensitive`; all HR/bank/salary PII reads (`GET /staff/:id/sensitive`) and CSV exports (`GET /staff/export`) emit mandatory audit logs. Provisioning sends expiring 24h single-use invite links (no default passwords), and offboarding revokes active DB + Redis sessions immediately.
> **Note on `admissions`:** Public intake (`POST /admissions/public/enquiry`) requires CAPTCHA (`CaptchaProvider` interface), parent phone/email OTP verification (`POST /admissions/public/otp/request` + `verify`), Redis real-IP rate-limiting (`trust proxy`), and DPDP parental consent recorded under `PUBLIC_ADMISSIONS_INTAKE` (`INSERT`-only RLS). Status lookup (`POST /admissions/public/status`) requires CSPRNG reference number + guardian contact second factor under `PUBLIC_STATUS_LOOKUP` with uniform non-enumerable miss responses. Government ID is collected strictly post-shortlist (`POST /admissions/applications/:id/gov-id`); final `APPROVED` decision (`admissions:approve`) is restricted exclusively to `PRINCIPAL`; uploads enforce magic-byte verification, malware scanning, metadata stripping, randomized S3 object keys, attachment downloads, and per-application caps (`5` files / `5 MB`).
> **Note on `announcements` & `privacy_dsar`:** Teachers (`OWN_CLASSES`) route student-targeted notices to linked Guardians by default (`TEACHER_DIRECT_STUDENT_MESSAGING_ENABLED=false`). Non-Principal users cannot send emergency broadcasts (`403`), CR/LF headers and unsafe template vars are blocked/escaped, `notifications` enforces strict `"recipientUserId" = sms_current_user_id()` RLS, and `notification_preferences` allows opting out of non-essential categories while always delivering mandatory/emergency alerts. `PRIVACY_DSAR` requires password/TOTP identity re-verification, rate-limiting, single-use `300s` export links, and dual-approved erasure (grace period + legal-hold check + second approver + `anonymisationManifest` while preserving statutory ledgers). Retention defaults to `dryRun: true` requiring explicit `confirmExecution: true` + recorded approver. Library fines enforce bidirectional uniqueness preventing double-invoicing and route waivers strictly through Fees `FeeAdjustmentRequest` maker-checker.
> **Note on `reports_analytics`:** Reports execute strictly inside the **requesting user's own RLS context** (never a `SYSTEM_*` context) against a fixed per-role catalog (no free-form SQL), enforcing `<5` small-group suppression on aggregates, formula-sanitized CSV exports capped at `1000` rows excluding sensitive fields, expiring async export URLs (`300s`), and mandatory `audit_logs` tracking. `SUPER_ADMIN` is restricted strictly to `SYSTEM_AUDIT_SUMMARY` and denied academic/finance/admissions reports (`403`).
> **Note on `content` & `CONTENT_EDITOR`:** `CONTENT_EDITOR` holds `mfaRequired: true` alongside `SUPER_ADMIN` and `PRINCIPAL` so all public website mutations require MFA-verified sessions. `CONTENT_EDITOR` is denied `students`, `students_sensitive`, `staff` (`ALL`), `grades`, `invoices_payments`, `public_inbox`, and `content:publish`/`content:delete`. Maker-Checker requires `publishedById !== authorId && publishedById !== submittedById` across pages, news, notices, events, downloads, gallery, staff directory, testimonials, job postings, and site settings (requiring at least **two** eligible MFA-verified publishers per [OWNERSHIP.md](OWNERSHIP.md)); only `PRINCIPAL` may execute an emergency notice publish (`isEmergency = true`, mandatory `emergencyReason`, high-severity audit + alert). Tagging an identifiable student in gallery/news enforces active `ParentalConsent(purpose = MEDIA_COMMUNICATION, status = GRANTED)`, publish-time PII text scans check student names/class details, and consent withdrawal synchronously unpublishes affected items in the same DB transaction. Public unauthenticated reads execute strictly under `PUBLIC_CONTENT` (`SELECT` only on published rows across the 12 public content tables) via a dedicated DB connection pool.
> **Note on `public_inbox`:** Public Contact and Careers intake executes under `PUBLIC_INBOX_INTAKE` (`INSERT`-only via `$executeRaw` without `RETURNING` on `public_contact_submissions` and `public_career_applications`). Triage and resume downloads inside the SMS portal are restricted to `PRINCIPAL` (`R,U,D,M`), `SUPER_ADMIN` (`R,M`), and `ADMISSIONS` (`R,U` scoped to careers/intake triage), with `FORCE ROW LEVEL SECURITY`, ClamAV + PDF metadata scrubbing on resumes, retention cleanup (`180d` contact / `365d` careers), DSAR export/erasure inclusion, and zero message bodies in logs.
