# Production Email & India TRAI DLT SMS Provider Selection Matrix

> [!NOTE]
> **`PRE-LIVE-1` Integration Readiness:** Provider interfaces are already implemented cleanly in [MailProvider](../apps/api/src/common/mail/mail.provider.ts) (`SmtpTlsMailProvider` via `nodemailer` TLS 1.2+, `HttpMailProvider`) and [SmsProvider](../apps/api/src/common/sms/sms.provider.ts) (`TraiDltSmsProvider`), plus replay/rotation-protected webhook callbacks (`POST /api/v1/communications/webhooks/delivery`). Selecting and contracting vendors completes `GL-1` / DNS & Secrets Manager provisioning.

---

## 1. Non-Negotiable Technical & Compliance Selection Criteria

Any selected Email or SMS provider **must** pass every gate below before procurement sign-off:

| Criterion | Transactional Email Requirement | India TRAI DLT SMS Requirement |
| --- | --- | --- |
| **India Region Residency** | Dedicated **`ap-south-1` (Mumbai)** or **`ap-south-2` (Hyderabad)** region endpoint; DPDP DPA confirming data-at-rest stays in India | Aggregator servers & logs hosted inside India; formal DPDP Sub-Processor DPA |
| **Transport & Webhook Security** | Authenticated TLS `1.2+` SMTP (`587` STARTTLS / `465` SMTPS) or HTTPS REST API; HMAC-signed bounce/delivery webhooks | HTTPS REST endpoint supporting bearer token (`SMS_API_KEY`); HMAC-SHA256 signed delivery callbacks with replay ID/timestamp |
| **Deliverability & Anti-Spoofing** | Custom domain 2048-bit DKIM signing, strict SPF (`-all`), DMARC (`p=reject`), dedicated IP/reputation dashboard | Native **TRAI DLT scrubbing** enforcing `peEntityId`, `senderId` Header, and per-flow `templateId` (`OTP`, `NOTICE`, `INVITE`) |
| **Latency & SLA** | `< 5s` API/SMTP acceptance, `>= 99.9%` contractual SLA, sub-minute OTP delivery | `< 5s` OTP dispatch on Transactional/Service-Implicit DLT routes, multi-telco (Jio/Airtel/Vi/BSNL) fallback, `>= 99.9%` SLA |
| **Cost Predictability** | Transparent per-1,000 email pricing covering `~50k–200k` monthly notices/receipts/OTPs | Per-SMS DLT segment pricing + zero hidden DLT template registration surcharges |

---

## 2. Candidate Evaluation Matrix

### 2.1 Transactional Email Candidates (Verify Pricing & DPA at Contract Time)

| Provider | Protocol Support | India Data Residency | Deliverability / Auth | Webhook Alignment (`POST .../webhooks/delivery`) | Indicative Cost / Fit |
| --- | --- | --- | --- | --- | --- |
| **Amazon SES (`ap-south-1` Mumbai)** *(Recommended Baseline)* | Both `smtp_tls` (587/465 TLS 1.2+) & `http_api` | **Yes (`ap-south-1` Mumbai)** | Custom DKIM 2048, SPF, DMARC, strict bounce suppression | SNS -> small signed forwarder or SES EventBridge -> HMAC callback | **Very Low** (pay-per-email; fits existing AWS VPC/KMS/S3 stack) |
| **Postmark** | SMTP TLS + HTTPS REST (`http_api`) | Verify EU/US residency (no native Mumbai DC) | Industry-leading transactional inbox placement & fast OTP stream | Native signed JSON delivery/bounce webhooks | Moderate-High; watch DPDP India data-residency requirement |
| **Resend / Mailgun** | HTTPS REST + SMTP TLS | Region-dependent (`ap` availability varies by plan) | Clean DX + DKIM/DMARC wizard | Native Ed25519/HMAC signed webhooks | Moderate; confirm Mumbai data-pinning before signing |

### 2.2 India TRAI DLT SMS Aggregator Candidates

| Provider | TRAI DLT Compliance (`PE` / `Header` / `Template`) | India Residency & Telco Peering | Delivery Webhook & API Fit (`TraiDltSmsProvider`) | Notes for Pilot Verification |
| --- | --- | --- | --- | --- |
| **MSG91** | Native DLT PE/Header/Template mapping & template sync | India-hosted (`Mumbai`/local telco binds) | Clean JSON HTTPS API + customizable delivery webhook callback | Widely used for Indian EdTech/fintech OTPs; confirm dedicated webhook HMAC secret support |
| **Kaleyra / Gupshup Enterprise** | Full DLT Principal Entity + multi-operator scrubbing | India Tier-1 telco direct binds | HTTPS REST + DLR webhooks (`DELIVERED` / `FAILED` / error codes) | Strong enterprise SLA; check onboarding lead time |
| **Amazon SNS (`ap-south-1` India SMS)** | Supports `AWS.SNS.SMS.EntityId` & `TemplateId` attributes | **Yes (`ap-south-1` Mumbai)** | Native AWS IAM/SNS | Simpler billing under single AWS account, though DLT template debugging UX is less rich than specialized Indian aggregators |

---

## 3. Pre-Cutover Vendor Onboarding Steps (`GL-1`)

1. Complete School **TRAI DLT Principal Entity** KYC & register **Header (`SMS_DLT_SENDER_ID`)** + approved English/Hindi templates for **`OTP`**, **`NOTICE`**, and **`INVITE`**.
2. Provision **two isolated vendor sub-accounts / API keys** (Staging sandbox vs Production) stored exclusively in Secrets Manager (`ProductionSecurityGuard` enforces `https://` URLs with SSRF validation).
3. Configure DNS (`SPF -all`, `2048-bit DKIM`, `DMARC p=reject`) and validate real inbox/SMS delivery across Airtel, Jio, and Vi handsets during Stage 1 synthetic testing before closing `GO_LIVE_CHECKLIST.md` Gate `GL-1`.
4. Configure per-provider rotated secrets (`COMM_WEBHOOK_SECRETS_JSON`) on `POST /api/v1/communications/webhooks/delivery` and verify monotonic `QUEUED -> SENT -> DELIVERED / FAILED` transitions.
