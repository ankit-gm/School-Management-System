# RBAC + ABAC Permission Matrix

## 1. Enforcement Model (Deny by Default)

1. **Data-Driven Permissions:** Every permission is stored in PostgreSQL as `(resource, action, scope)` and attached to roles via `role_permissions`.
2. **Deny by Default:** If no matching `RolePermission` grants `(resource, action)` for the user's assigned roles, access is **denied (`403 Forbidden`)**. Every NestJS route requires `@CheckPolicies(...)` (or explicit `@Public()` / `@SkipPolicyCheck()`).
3. **Attribute-Based Scoping (`scope`):**
   - `ALL` — School-wide access across all records.
   - `OWN_CLASSES` — Teacher access limited to `ClassSection`s where `classTeacherId == staffProfileId` OR `ClassSubjectTeacher` matches `(classSectionId, subjectId, staffProfileId)`.
   - `OWN_CHILDREN` — Parent access limited to `Student`s linked via `StudentGuardian`.
   - `OWN` — Self-service access limited to the actor's own user/student/staff/loan/notification records.
4. **Privilege-Escalation Guardrails (Super Admin UI):**
   - Super Admin can toggle permissions for any non-system permission or role via `PUT /api/v1/roles/:id/permissions`.
   - Built-in `SUPER_ADMIN` role retains non-removable baseline `roles:manage`, `users:manage`, and `settings:manage` invariants so an admin cannot accidentally lock out the entire platform.
   - Users cannot assign a role higher/broader than their own permissions, and every role/permission change is written to `audit_logs` and invalidates affected users' cached abilities in Redis.

---

## 2. Role Codes

| # | Role Code | Display Name | MFA Policy |
| --- | --- | --- | --- |
| 1 | `SUPER_ADMIN` | Super Admin | Strongly recommended / configurable mandatory |
| 2 | `PRINCIPAL` | Principal / Administrator | Strongly recommended / configurable mandatory |
| 3 | `ACADEMIC_COORDINATOR` | Academic Coordinator | Optional |
| 4 | `TEACHER` | Teacher | Optional |
| 5 | `ACCOUNTANT` | Accountant | Optional |
| 6 | `ADMISSIONS` | Admissions / Front Office | Optional |
| 7 | `LIBRARIAN` | Librarian | Optional |
| 8 | `PARENT` | Parent | Optional |
| 9 | `STUDENT` | Student | Optional |

---

## 3. Resource × Action Permission Matrix

**Legend:** `C` = Create, `R` = Read, `U` = Update, `D` = Delete (soft delete), `E` = Export, `M` = Manage (full/approve/publish/assign).  
Scope suffixes: `(all)` = `ALL`, `(cls)` = `OWN_CLASSES`, `(ch)` = `OWN_CHILDREN`, `(own)` = `OWN`, `—` = Denied.

| Resource | Super Admin | Principal | Academic Coord | Teacher | Accountant | Admissions | Librarian | Parent | Student |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `school_settings` | C,R,U,M (all) | R,U (all) | R (all) | R (all) | R (all) | R (all) | R (all) | — | — |
| `users` | C,R,U,D,M (all) | R,U (all) | R (all) | R (own) | R (own) | R (own) | R (own) | R (own) | R (own) |
| `roles_permissions` | C,R,U,D,M (all) | R (all) | — | — | — | — | — | — | — |
| `academic_setup` (years/terms/classes/subjects) | C,R,U,D,M (all) | C,R,U,D,M (all) | C,R,U,M (all) | R (all) | R (all) | R (all) | R (all) | R (ch) | R (own) |
| `timetable` | C,R,U,D,M (all) | C,R,U,D (all) | C,R,U,D,M (all) | R (all) | — | R (all) | — | R (ch) | R (own) |
| `admissions` (enquiries & applications) | C,R,U,D,E,M (all) | R,U,M (all) | R (all) | — | R (all) | C,R,U,M (all) | — | — | — |
| `students` (profile & enrollments) | C,R,U,D,E,M (all) | C,R,U,D,E (all) | R,U (all) | R (cls) | R (all: basic) | C,R,U (all) | R (all: basic) | R (ch) | R (own) |
| `students_sensitive` (govt ID, medical, docs) | C,R,U,D (all) | R,U (all) | — | — | — | C,R,U (all) | — | R (ch) | R (own) |
| `staff` (profiles & HR/bank PII) | C,R,U,D,E (all) | C,R,U,E (all) | R (all: non-PII) | R (own) | R (all: payroll) | — | R (own) | — | — |
| `attendance` | C,R,U,D,E (all) | R,U,E (all) | R,E (all) | C,R,U (cls) | — | — | — | R (ch) | R (own) |
| `assignments` & `remarks` | C,R,U,D (all) | R (all) | R,U (all) | C,R,U,D (cls) | — | — | — | R (ch) | R,U (own submit) |
| `exams` (definitions & schedule) | C,R,U,D,M (all) | C,R,U,M (all) | C,R,U,D,M (all) | R (all) | — | — | — | R (ch) | R (own) |
| `grades` (marks & report cards) | C,R,U,D,E,M (all) | R,U,E,M (all) | R,U,E,M (all) | C,R,U (cls) | — | — | — | R,E (ch: published) | R,E (own: published) |
| `fee_structures` | C,R,U,D (all) | R,U (all) | — | — | C,R,U,D (all) | R (all) | — | R (ch) | R (own) |
| `invoices_payments` (billing, receipts, dues) | C,R,U,D,E,M (all) | R,E (all) | — | — | C,R,U,E,M (all) | R (all) | — | R,C-pay (ch) | R (own) |
| `library_catalog` (books & copies) | C,R,U,D (all) | R (all) | R (all) | R (all) | — | — | C,R,U,D (all) | R (all) | R (all) |
| `library_circulation` (loans & fines) | C,R,U,D,M (all) | R (all) | — | R (own) | R (all: fines) | — | C,R,U,M (all) | R (ch) | R (own) |
| `announcements` | C,R,U,D,M (all) | C,R,U,D,M (all) | C,R,U (all) | C,R (cls) | C,R (all: fees) | C,R (all) | C,R (all) | R (ch/all) | R (own/all) |
| `reports_analytics` | R,E (all) | R,E (all) | R,E (academic) | R (cls) | R,E (finance) | R,E (admissions) | R,E (library) | — | — |
| `audit_logs` | R,E (all) | R (all) | — | — | — | — | — | — | — |
| `privacy_dsar` (export / erasure) | C,R,M (all) | R,M (all) | — | C,R (own) | C,R (own) | C,R (own) | C,R (own) | C,R (own/ch) | C,R (own) |

> **Note on `students:read` for Accountant & Librarian:** They receive non-sensitive directory fields (`id`, `admissionNumber`, `firstName`, `lastName`, `classSection`) required to issue invoices or books, enforced via explicit DTO projections and `students_sensitive` separation.
> **Note on Parent/Student grades:** Only `ReportCard` / `ExamResult` records whose parent `Exam.publishedAt` is non-null are visible to `PARENT` and `STUDENT` scopes.
