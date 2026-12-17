# Privacy & Regulatory Legal Review Brief (India DPDP Act 2023, TRAI DLT & Financial Compliance)

> [!IMPORTANT]
> **Gate `GOV-1` / `GL-3` Prerequisite:** Every `[LEGAL REVIEW PLACEHOLDER]` in [OPERATIONS_RUNBOOK.md](OPERATIONS_RUNBOOK.md#52-statutory-notification-timelines-legal-review-placeholder) and retention constants in [env.config.ts](../apps/api/src/common/config/env.config.ts) must receive written legal sign-off before Stage 2 live onboarding (`GO_LIVE_CHECKLIST.md`).

---

## Summary of Implemented Technical Controls (For Counsel Context)

- Encrypted-at-rest sensitive columns (`AES-256-GCM`, 8 fields including `govIdEncrypted`, `medicalNotesEncrypted`, `bankAccountEncrypted`, `salaryEncrypted`, `totpSecretEncrypted`) and deterministic HMAC blind index (`govIdHmac`).
- Mandatory PostgreSQL `FORCE ROW LEVEL SECURITY` under non-owner `sms_app` (`NOBYPASSRLS`) plus CASL endpoint authorization and audited break-glass for `SUPER_ADMIN` sensitive reads.
- Single-use DSAR export archives, dual-approved (`PRINCIPAL` + second `SUPER_ADMIN`/`PRINCIPAL` checker) account erasure with legal-hold blocks, and pseudonymous external erasure ledger (`ERASURE_LEDGER_PATH`) preventing restored DB backups from resurrecting erased children's records.

---

## Open Questions Requiring External Legal Opinion

### 1. Verifiable Parental Consent for Minors (DPDP Act 2023 §9 & Draft DPDP Rules)
1. **Sufficiency of Consent Verification Channels:** Currently `admissions` consent records support OTP verification (`SMS`/`Email`) and verified staff intake flags (`ParentalConsent`). Under finalized DPDP Rules for verifiable parental consent, is **SMS/email OTP + admissions desk verification of parent government ID** legally sufficient for school enrollment, or must the portal integrate **DigiLocker / Aadhaar e-Sign / virtual token verification** before launch?
2. **Guardian Authority & Custody Disputes:** When two guardians claim parental authority, what evidentiary workflow and portal UI controls must govern revoking consent or changing primary guardian access?
3. **Consent Withdrawal During Active Enrollment:** If a parent withdraws consent mid-academic year, which processing activities remain mandatory under **legitimate educational/legal obligation exemptions** versus optional features (e.g., notice broadcasts, library)?

### 2. Children's Data Processing Restrictions (DPDP Act 2023 §9(2)–(3))
1. Confirm that the system's zero-third-party-analytics architecture (no behavioral ad pixels, tracking cookies, or profiling) satisfies DPDP §9 prohibitions on behavioral monitoring and targeted advertising directed at children.
2. Confirm whether automated **attendance-absence alerts**, **report-card grade calculations**, or **fee overdue reminders** require explicit notice/consent wording in the multilingual portal (`en`/`hi`).

### 3. Statutory Data Retention Periods vs. Storage Limitation
Please confirm minimum & maximum statutory retention mandates applicable to an Indian K-12 institution so defaults can be locked cleanly:

| Data Category | Current Configurable Default | Statutory / Legal Question for Counsel |
| --- | --- | --- |
| **Fee Invoices, Receipts, Credit Notes & Ledgers** | Retained during active statutory window (protected against DSAR erasure; payer metadata minimized/anonymized where lawful) | Confirm exact statutory retention under Income Tax Act, GST rules (if applicable), and Society/Trust audit statutes (`7` vs `8` fiscal years). |
| **Audit Hash-Chain Logs (`audit_logs` & WORM S3)** | `7` years (`AUDIT_WORM_RETENTION_DAYS=2555`) | Confirm whether `7` years aligns with IT Act / CERT-In directions / school statutory audit needs, and approve pseudonymization/retention of `actorUserId`/`ipAddress` post-erasure. |
| **Academic Transcripts, Report Cards & Enrolments** | Active enrollment + archival | Confirm CBSE / ICSE / State Board minimum retention for transfer certificates (TC) and grade ledgers after a student leaves or graduates. |
| **Medical Alerts & Gov IDs (`govIdEncrypted`, `medicalNotesEncrypted`)** | Purged/erased upon valid DSAR unless under `legalHold` | Confirm exact scope of `legalHold` criteria and immediate purge timing upon graduation/withdrawal. |
| **Rejected Admission Enquiries/Applications & Internal Messages** | `REJECTED_APPLICATION_RETENTION_DAYS=90`, `MESSAGE_RETENTION_DAYS=180` | Confirm whether `90` days and `180` days appropriately balance grievance/admission appeals with DPDP data minimization. |

### 4. Right to Erasure vs. Statutory Retention & External Erasure Ledger
1. Confirm `ERASURE_GRACE_PERIOD_DAYS=14` cooling-off period and dual-approval (`Maker != Checker`) comply with DPDP Rule timelines for fulfilling erasure requests ("without undue delay" / specified SLA).
2. Confirm legal validity of storing **keyed HMAC pseudonyms (`dpdp-erasure-ledger-v2`) outside PostgreSQL backups** (`ERASURE_LEDGER_PATH`) solely to ensure disaster-recovery restores never resurrect legally erased PII, and specify how long those HMAC pseudonyms themselves must be retained (currently aligned to DB backup lifecycle `35d–12m`).

### 5. Mandatory Breach Notification Timelines (`[LEGAL REVIEW PLACEHOLDER]`)
Provide final approved statutory notification clocks & templates for `OPERATIONS_RUNBOOK.md §5.2`:
- **CERT-In:** Does the **`6-hour`** reporting window under CERT-In Directions (2022) apply to this school/vendor entity type, and who files?
- **Data Protection Board of India (DPB) & Affected Parents/Staff:** Exact initial report deadline (`72 hours` vs "without delay") + full-detail follow-up timeline under finalized DPDP Rules, including required fields in parental breach notices (`en` & `hi`).

### 6. TRAI DLT Commercial SMS Consent & Content Rules
1. Confirm classification of OTP (`consent`, `admissions`), attendance alerts, fee receipts/reminders, and school notices under **TRAI TCCCPR Transactional vs. Service-Implicit vs. Service-Explicit** DLT categories.
2. Confirm whether non-mandatory parent announcements (`NotificationsService` user opt-out preferences) satisfy TRAI preference/opt-out rules and review the exact approved Hindi/English DLT SMS template text prior to registration.

### 7. Financial & Payment Data Handling (Razorpay / RBI PA-PG)
- The system **never collects, handles, or stores** raw card PAN, CVV, UPI PINs, or net-banking credentials; checkout executes inside Razorpay's hosted PCI-DSS widget while the school persists only `razorpayOrderId`, `razorpayPaymentId`, receipt numbers, and amounts (`ReconciliationException`, `PaymentWebhookEvent`). Confirm there are no RBI Payment Aggregator compliance or KYC display omissions in parent fee receipts (`RCPT-*`) or refund turnaround terms.
