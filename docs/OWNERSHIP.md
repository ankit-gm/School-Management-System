# Security, Operations & Compliance Ownership Matrix

> [!NOTE]
> Populate named individuals and verified notification addresses in the school's private operational directory (and Secrets Manager / Alertmanager) prior to Stage 2 live data onboarding ([GO_LIVE_CHECKLIST.md](GO_LIVE_CHECKLIST.md)). **Do not commit personal phone numbers or private email addresses to Git.**

---

## 1. Operational Cadence & Role Ownership (RACI)

**Legend:** **R** = Responsible (executes work), **A** = Accountable (final sign-off / escalation owner), **C** = Consulted, **I** = Informed.

| Workstream / Control | Cadence | Platform / DevOps Lead | Backend Security Lead | DBA / Infra Lead | School Principal | Finance Controller | Legal / DPO |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **OS, Node, Docker & npm Patching** (`Dependabot` monthly grouped PRs; immediate CVEs) | Continuous + Monthly | **R / A** | **C** | I | I | I | I |
| **`Prisma 7` Major Migration Gate** (`PRISMA-7`, review-by `2027-03-01`) | Quarterly / Milestone | C | **R / A** | C | I | I | I |
| **Alert Triage & 24x7 Paging** (`SmsHttp5xxErrorRateHigh`, `SmsPostgresConnectionSaturation`, `SmsAuditWriteFailure`, `SmsAuditExportMissed`) | Real-time (`15m` SLA) | **R / A** | **C** *(Security/Audit alerts)* | **C** *(DB saturation)* | I | I | **I** *(if breach suspected)* |
| **Finance Webhook & Reconciliation Alerts** (`SmsRazorpayWebhookFailures`, `SmsReconciliationExceptionsOpen`) | Real-time (`1h`) + Daily | **C** | **I** | I | I | **R / A** | I |
| **Encrypted Backups & Restore Drills** (`backup-db.sh`, `restore-drill.sh`, WORM `sms_audit_logs` uploads) | Nightly auto + **Monthly Restore Drill** | C | C | **R / A** | I | I | I |
| **External DPDP Erasure Ledger Verification** (`ERASURE_LEDGER_PATH` + Stage/Pre-prod replay test) | Monthly + Per DSAR Erasure | C | R | **R** | **A** | C | **A** |
| **RBAC, Break-Glass & Role Permission Reviews** (`user_roles`, `role_permissions`, `mfaEnabled` audit) | **Quarterly** + On Staff Offboarding | I | **R** | I | **A** | C *(Accountant roles)* | C |
| **Public Website Content Governance** (Maker != Checker; **minimum 2 eligible MFA-verified publishers** across `PRINCIPAL` / `SUPER_ADMIN`) | Continuous + Quarterly Access Check | C *(Revalidation/CDN)* | **C** *(MFA & audit)* | I | **R / A** *(Primary Publisher + Emergency Notices)* | I | C *(DPDP Consent)* |
| **Domain Registrar, DNS, CDN, Hosting & GitHub Security** (MFA, registrar lock, `CAA`/`DNSSEC`, **minimum 2 independent admins**, offline recovery codes) | Quarterly + On Admin Change | **R / A** | **R** *(Secondary Admin)* | C | **I** | I | I |
| **Key & Secret Rotation** (`ENCRYPTION_KEYS_JSON`, `BLIND_INDEX_HMAC_SECRET`, `JWT_ACCESS_SECRET`, `RAZORPAY_*`, `COMM_WEBHOOK_SECRETS_JSON`, `SITE_REVALIDATION_SECRET`, `sms_backup`) | **Every 90–180 Days** (or immediate on compromise) | **R** | **R / A** | **R** *(`sms_backup`)* | I | **C** *(Razorpay)* | I |
| **DPDP DSAR Approvals & Legal Holds** (Dual-Approval `Maker != Checker`) | Per Request (Statutory SLA) | I | C *(Executes CLI/jobs)* | I | **R / A** | C *(Fee statutory holds)* | **A** |

---

## 2. Prometheus Alert Routing & Playbook Ownership

Matches [infra/alerts/prometheus-alerts.yml](../infra/alerts/prometheus-alerts.yml) & [infra/alerts/alertmanager.yml](../infra/alerts/alertmanager.yml):

| Alert Name | Severity & Route | Primary Responder | Mandatory First Action |
| --- | --- | --- | --- |
| `SmsAuditWriteFailure` | `critical` -> PagerDuty + `OPS_ONCALL_EMAIL` | Platform / Security Lead | Halt risky admin changes immediately; verify Postgres connectivity & disk space; fail-closed guarantees zero un-audited mutations occurred. |
| `SmsAuditExportMissed` | `critical` -> PagerDuty + `#sms-ops-alerts` | Platform / Security Lead | Inspect `audit-export` BullMQ worker, `AUDIT_ARCHIVE_DIR`, and separate-account `AUDIT_WORM_S3_URI` upload logs; re-run `export-audit-chain.ts`. |
| `SmsRazorpayWebhookFailures` | `critical` -> PagerDuty + `#sms-finance-alerts` + `FINANCE_CONTROLLER_EMAIL` | Backend Security + Finance | Check `RAZORPAY_WEBHOOK_SECRET` mismatch vs replay/HMAC spoof logs; trigger `FeesReconciliationService` catch-up scan. |
| `SmsReconciliationExceptionsOpen` | `warning` -> `#sms-finance-alerts` + `FINANCE_CONTROLLER_EMAIL` | Finance Controller | Triage open exceptions in Accounting portal (`OVERPAYMENT`, `AMOUNT_MISMATCH`, `LATE_PAYMENT_AFTER_VOID`). |
| `SmsFailedLoginSpike` | `warning` -> `#sms-ops-alerts` | Backend Security Lead | Inspect `audit_logs` `AUTH_LOGIN_FAILED` IPs; verify WAF rate-limits and confirm no credential stuffing succeeded. |
| `SmsHttp5xxErrorRateHigh` | `critical` -> PagerDuty + `#sms-ops-alerts` | Platform On-Call | Correlate Pino logs by `requestId`, check `/api/v1/health/ready` internally, roll back bad release if triggered post-deploy. |
| `SmsBullMqQueueBacklog` | `warning` -> `#sms-ops-alerts` | Platform On-Call | Check Redis memory/latency (`noeviction`), inspect `notifications:dlq`, verify SES/TRAI DLT relay availability. |
| `SmsPostgresConnectionSaturation` | `critical` -> PagerDuty + `#sms-ops-alerts` | DBA / Infra Lead | Inspect `pg_stat_activity`, idle-in-transaction locks, or PgBouncer pool saturation. |
| `SmsPublicPurgeFailed` | `critical` -> `#sms-ops-alerts` + Principal Portal Alert | Platform / Security Lead | Verify `SITE_REVALIDATE_URL` / `SITE_REVALIDATION_SECRET`, check CDN purge connectivity, manually trigger revalidation/CDN invalidation, and confirm short ISR TTL backstop (`<= 60s` for identifiable media). |

> **Minimum Two Eligible Publishers Policy:** Because Maker-Checker strictly forbids self-publishing (`publishedById !== authorId && publishedById !== submittedById`), the school **must** maintain at least **two distinct, active, TOTP MFA-enrolled publisher accounts** (`PRINCIPAL` and/or `SUPER_ADMIN`) at all times so routine or urgent content approvals and takedowns never deadlock during leave.

---

## 3. Designated Support & Incident Contact Directory (Template)

Store populated runtime details in the school's restricted operational wiki / Secrets Manager (never committed cleanly to source control):

| Role / Contact Slot | Assigned Person / Team | Primary Channel | Fallback / Escalation |
| --- | --- | --- | --- |
| **Platform / SRE On-Call** | `[ASSIGN NAME]` | PagerDuty Service `sms-prod` | Secondary SRE Lead (`+15m` auto-escalate) |
| **Backend & Application Security Lead** | `[ASSIGN NAME]` | `#sms-ops-alerts` / Encrypted Chat | CTO / Engineering Head |
| **DBA & Backup Custodian (`sms_backup`)** | `[ASSIGN NAME]` | `#sms-ops-alerts` / PagerDuty | Secondary Cloud Infra Lead |
| **School Grievance Officer / DPO (DPDP Act 2023)** | `[ASSIGN NAME]` | `privacy@school.example` | School Trust Legal Counsel |
| **School Principal (Emergency Notices & Dual Erasure Checker)** | `[ASSIGN NAME]` | Admin Portal + Internal Phone | Vice Principal / Managing Trustee |
| **Finance Controller (Razorpay & Receipt Ledgers)** | `[ASSIGN NAME]` | `accounts@school.example` / `#sms-finance-alerts` | School Treasurer |
| **External Email / TRAI DLT / Razorpay Vendors** | `[VENDOR ACCOUNT REPS]` | Vendor Enterprise Priority Portal | Account Manager Escalation Matrix |
