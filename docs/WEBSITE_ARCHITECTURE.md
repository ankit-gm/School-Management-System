# Public School Website Architecture (`docs/WEBSITE_ARCHITECTURE.md`)

> **Status:** Phase A Design Specification (branch `feat/public-website`) — awaiting review before Phase B implementation.
> **Baseline Security Invariant:** None of the controls in [SECURITY.md](../SECURITY.md) or [ARCHITECTURE.md](../ARCHITECTURE.md) are relaxed. Existing student, guardian, staff HR, fee, attendance, and exam tables remain completely inaccessible to the public website and to the `PUBLIC_CONTENT` PostgreSQL context.

---

## 1. Goals & Core Isolation Principles

1. **Bilingual Public Experience (`en` + `hi`):** Fast, accessible (WCAG 2.1 AA), SEO-complete public school website in `apps/site` using Next.js App Router, strict TypeScript, Tailwind CSS, and `next-intl` (`en` and `hi` with Devanagari font subsetting).
2. **Single-Portal Content Governance:** Authorized school staff manage all website content inside the existing authenticated SMS portal (`apps/web`). There is **no separate CMS admin backend** and **no separate admin database**.
3. **Origin, Cookie & Credential Separation:**
   - Public Website: `https://www.<school-domain>` (`apps/site`)
   - Authenticated SMS Portal: `https://app.<school-domain>` (`apps/web`)
   - API: `https://api.<school-domain>` (`apps/api`)
   - `apps/site` **never** sets or receives `sms_access`, `sms_refresh`, or `sms_csrf` cookies, **never** issues `credentials: "include"` requests, and **never** renders a login form (it provides a plain link to `https://app.<school-domain>` with a clear explanation that fee payments, report cards, and student portals live inside the authenticated portal).
4. **Public Content API & RLS Isolation:** `apps/site` never connects to PostgreSQL, Redis, or private S3/MinIO buckets. It consumes only:
   - Read-only `GET /api/v1/public-content/*` endpoints (`@Public()`, DTO allowlists, `PUBLIC_CONTENT` RLS context, dedicated `PublicPrismaService` DB connection pool, separate `public` throttle bucket).
   - Existing `GET/POST /api/v1/admissions/public/*` endpoints (CAPTCHA + OTP-verified DPDP parental consent + rate limits).
   - New `POST /api/v1/public-inbox/*` intake endpoints (Contact & Careers forms via `PUBLIC_INBOX_INTAKE` `INSERT`-only context).
   - **Deployment Isolation Option:** Public routes (`public-content`, `public-inbox`, `admissions/public`) can run inside the primary `apps/api` process with a dedicated `PublicPrismaService` pool (`PUBLIC_DATABASE_URL`) and separate Redis throttle namespace (`public:*`), **or** be deployed as an isolated read-only/intake replica (`API_SURFACE_MODE=public` vs `portal`) behind CDN/WAF.
5. **High Availability via Static Generation + ISR:** Pages use Static Generation (SSG) + Incremental Static Regeneration (`revalidate = 60`–`300` fallback) + authenticated HMAC-signed on-demand revalidation webhooks (`/api/revalidate`), so public pages continue serving from CDN/Next.js cache even if `apps/api` is temporarily unavailable.

---

## 2. System Topology & Trust Boundaries

```mermaid
flowchart TB
    Visitor["Public Visitor Browser (Unauthenticated)"]
    Staff["Authorized Staff Browser (MFA-verified)"]
    CDN["CDN / WAF / TLS Reverse Proxy"]

    Site["apps/site (www.<school-domain>)<br/>Next.js App Router SSG/ISR + Nonce CSP"]
    Web["apps/web (app.<school-domain>)<br/>SMS Portal + Content Management UI"]
    Api["apps/api (api.<school-domain>)<br/>NestJS + Route-Scoped CORS + BullMQ"]

    Pg["PostgreSQL 16 (sms_app NOBYPASSRLS + FORCE RLS)<br/>PUBLIC_CONTENT (SELECT published only) | PUBLIC_INBOX_INTAKE (INSERT only)"]
    Redis["Redis 7<br/>Rate Limits, Public ETag/Response Cache, OTPs, BullMQ"]
    S3Priv["Private S3 / MinIO (sms-documents)<br/>Originals + Resumes + Student Docs"]
    S3Pub["Public Media Delivery Path / CDN Prefix<br/>Metadata-stripped responsive WebP/JPEG variants"]
    Av["ClamAV clamd (TCP 3310, fail-closed)"]
    Mail["Mail / SMS / CAPTCHA Providers"]

    Visitor -->|"HTTPS (zero auth cookies)"| CDN
    CDN --> Site
    CDN -->|"GET public-content/* (ETag + Cache-Control)"| Api
    CDN -->|"GET public-content/media/* (immutable variants)"| Api
    Site -->|"SSR/ISR fetch (no credentials)"| Api
    Visitor -->|"POST admissions/public/* & public-inbox/* (CAPTCHA + rate limit)"| Api

    Staff -->|"HTTPS + httpOnly cookies + CSRF + TOTP MFA"| Web
    Web -->|"credentials: include + X-CSRF-Token"| Api
    Api -->|"POST /api/revalidate (HMAC signed)"| Site

    Api -->|"SET LOCAL app.* + FORCE RLS (separate PublicPrismaService pool)"| Pg
    Api --> Redis
    Api -->|"Malware scan"| Av
    Api -->|"Private originals & resumes"| S3Priv
    Api -->|"Stripped responsive variants"| S3Pub
    Api -->|"OTP / Inbox alerts / CAPTCHA verify"| Mail
```

### 2.1 Route-Scoped CORS & CSRF Boundary

`apps/api` currently configures global CORS for `WEB_ORIGIN` with `credentials: true`. Extending `apps/api` to serve `apps/site` must **never** weaken `WEB_ORIGIN` isolation:

| Route Group | Allowed `Origin` | `credentials` | Methods | CSRF / Abuse Protection |
| --- | --- | --- | --- | --- |
| Portal & Auth routes (`/api/v1/auth/*`, `/students/*`, `/fees/*`, `/content/*`, `/public-inbox/admin/*`, etc.) | `WEB_ORIGIN` only (`SITE_ORIGIN` rejected) | `true` | `GET, POST, PUT, PATCH, DELETE, OPTIONS` | `JwtAuthGuard` + `PoliciesGuard` + `CsrfGuard` (`Origin == WEB_ORIGIN` + signed `sms_csrf` double-submit) |
| Public Content API (`GET /api/v1/public-content/**`) | `SITE_ORIGIN`, `WEB_ORIGIN` (for preview/dev), or no `Origin` (server-side ISR/curl) | `false` | `GET, HEAD, OPTIONS` | Read-only `@Public()`; Redis `@Throttle`; `Cache-Control: public`; `ETag` |
| Public Admissions Intake (`GET/POST /api/v1/admissions/public/**`) | `SITE_ORIGIN`, `WEB_ORIGIN` | `false` | `GET, POST, OPTIONS` | Existing `@SkipCsrf()` + `CaptchaProvider` + phone/email OTP + Redis IP/ref throttles |
| Public Inbox Intake (`POST /api/v1/public-inbox/contact`, `POST /api/v1/public-inbox/careers/apply`) | `SITE_ORIGIN`, `WEB_ORIGIN` | `false` | `POST, OPTIONS` | `@SkipCsrf()` + `CaptchaProvider` + honeypot + Redis IP throttles + CRLF/SSRF/upload checks |
| Webhooks (`/api/v1/fees/webhooks/razorpay`, `/api/v1/communications/webhooks/delivery`) | Server-to-server | `false` | `POST` | Raw-body HMAC signature + timestamp window + replay protection |

> **Implementation Note:** In `apps/api/src/main.ts`, `enableCors` will use a request-aware delegate `(req, callback)` inspecting `req.path` and `req.method` so `SITE_ORIGIN` receives `Access-Control-Allow-Origin: <SITE_ORIGIN>` with `Access-Control-Allow-Credentials: false` **only** on the explicitly allowlisted public prefixes and methods above. Any `SITE_ORIGIN` cross-origin request to an authenticated route receives no `Access-Control-Allow-Origin` header and is blocked by browsers and `CsrfGuard`.

### 2.2 Cookie & Token Isolation

- `apps/web` uses `COOKIE_DOMAIN` scoped strictly to `app.<school-domain>` (host-only cookie on `app.<school-domain>` when `COOKIE_DOMAIN` is unset — preferred so `www.<school-domain>` never receives portal cookies even via subdomain wildcard).
- `apps/site` sets **zero** authentication cookies and **zero** tracking cookies.
- Language preference (`en` / `hi`) in `apps/site` uses URL path routing (`/en/...`, `/hi/...`) rather than cookies whenever possible, avoiding unnecessary `Set-Cookie` headers that would inhibit CDN caching.

---

## 3. Public Content API & Database Isolation

### 3.1 Read-Only Endpoints (`apps/api/src/modules/public-content`)

All endpoints live under `/api/v1/public-content`, are marked `@Public()` and `@SkipPolicyCheck()`, use `ZodValidationPipe` on query/path params, apply Redis `@Throttle`, and emit `Cache-Control` + `ETag` (`304 Not Modified` on `If-None-Match`):

| Method & Path | Purpose | Caching (`Cache-Control`) | Pagination / Bounds |
| --- | --- | --- | --- |
| `GET /api/v1/public-content/site-settings` | School name, motto, address, official contacts, affiliations, academic calendar summary, social links, legal/grievance officer placeholders (`en`/`hi`) | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | Singleton DTO |
| `GET /api/v1/public-content/pages/:slug` | Published static/CMS page (`about`, `academics`, `admissions-info`, `facilities`, `privacy`, `terms`, `accessibility`, `custom`) | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | Single DTO by slug |
| `GET /api/v1/public-content/news` | Paginated published news posts (`?locale=en\|hi&page=1&limit=12&category=...`) | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | `limit <= 24`, `page <= 100` |
| `GET /api/v1/public-content/news/:slug` | Published news article detail + sanitized rich-text body + responsive cover image | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | Single DTO |
| `GET /api/v1/public-content/events` | Paginated/date-range events (`?from=...&to=...&page=1&limit=20`) | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | `limit <= 50`, `page <= 100` |
| `GET /api/v1/public-content/notices` | Paginated public notices/circulars (`?category=...&page=1&limit=20`) | `public, max-age=30, s-maxage=120, stale-while-revalidate=300` | `limit <= 50`, `page <= 100` |
| `GET /api/v1/public-content/gallery/albums` | Paginated published albums with cover image & item count | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | `limit <= 24`, `page <= 100` |
| `GET /api/v1/public-content/gallery/albums/:slug` | Album details + published, consent-cleared gallery items | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | `items <= 60` per page |
| `GET /api/v1/public-content/downloads` | Published prospectus, fee structure PDF, academic calendar, mandatory disclosures | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | `limit <= 50`, `page <= 100` |
| `GET /api/v1/public-content/downloads/:slug/file` | Streams sanitized PDF download (`Content-Disposition: attachment` or `inline` with `nosniff`, `CSP: sandbox`) | `public, max-age=300, s-maxage=900` | Single published asset |
| `GET /api/v1/public-content/staff-directory` | Consented leadership & faculty directory (`roleTitle`, `department`, `bio`, official role email) | `public, max-age=120, s-maxage=600, stale-while-revalidate=600` | `limit <= 50`, `page <= 100` |
| `GET /api/v1/public-content/testimonials` | Published testimonials (anonymous/parent-consented attribution only) | `public, max-age=120, s-maxage=600, stale-while-revalidate=600` | `limit <= 24` |
| `GET /api/v1/public-content/careers` | Open published job postings (`slug`, title, department, type, summary, deadline) | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | `limit <= 50` |
| `GET /api/v1/public-content/search` | Postgres full-text search across published pages, news, events, notices, downloads, careers (`?q=...&locale=en\|hi&limit=20`) | `public, max-age=30, s-maxage=60` | `q` 2..80 chars, `limit <= 20` |
| `GET /api/v1/public-content/media/:publicKey/:variant` | Public CDN-friendly responsive image endpoint (`320w.webp`, `640w.webp`, `1280w.webp`, `640w.jpg`, `og.jpg`) for published/consent-cleared assets only | Anonymous/group: `public, max-age=3600, s-maxage=86400`; Identifiable minor: `public, max-age=30, s-maxage=60, must-revalidate` | Allowlisted variant enum |

#### 3.1.1 CDN Caching Assumptions & Revalidation Callback Security

- **CDN Caching Assumptions:** Cache keys include normalized path + query parameters (`locale`, `page`, `limit`, `category`, `q`), honor `Vary: Accept-Language, Accept-Encoding`, ignore unvalidated `X-Forwarded-Host`/cookie headers on `public-content/*`, and never cache `4xx`/`5xx` responses or `public-inbox/*` / `admissions/public/*` POST responses. Identifiable student media uses short TTLs (`max-age=30, s-maxage=60, must-revalidate`) rather than `immutable` caching. Peak admission-season traffic (cache hit & miss) will be load-tested in Phase E.
- **Revalidation Callback Security (`POST /api/revalidate` on `apps/site`):**
  - Authenticated via dedicated `SITE_REVALIDATION_SECRET` (cryptographically distinct from `JWT_ACCESS_SECRET` and `CSRF_SECRET`) using HMAC-SHA256 over `${timestamp}.${nonce}.${rawBody}` (`X-Revalidate-Signature`).
  - Enforces a strict `±300s` timestamp window (`X-Revalidate-Timestamp`) and single-use nonce replay protection (`X-Revalidate-Nonce` stored in Redis/LRU cache for `600s`).
  - Validates `SITE_REVALIDATE_URL` via `validateExternalHttpsUrl` (or explicit local test loop in `NODE_ENV !== 'production'`); rejects requests missing API-origin/signature headers.
  - Performs **takedown confirmation** (verifies HTTP `200` + `{ revalidated: true }`); failures retry with exponential backoff in BullMQ (`public-content-purge`) and emit a high-severity `PUBLIC_CONTENT_PURGE_FAILED` audit + Prometheus alert (`SmsPublicPurgeFailed`). Short ISR TTL (`60s`–`300s`) acts as an automatic backstop.

### 3.2 DTO Allowlist & Anti-PII Guarantees

Every public DTO uses an explicit serializer/mapper (and Zod response schema in `packages/shared`) that strips all internal fields:
- **Never returned:** internal UUID `id`s (except where public resource key is opaque `publicId`/`slug`), `createdById`, `updatedById`, `approvedById`, `publishedById`, `authorEmail`, `staffProfileId`, `studentId`, `guardianId`, `deletedAt`, `deletedById`, internal moderation notes, or consent record IDs.
- Automated unit & E2E tests assert that serialized responses from every `/api/v1/public-content/*` endpoint contain zero forbidden keys (`email` on personal/author fields, `phone`, `govId`, `address`, `dob`, `studentId`, `staffProfileId`, `createdById`, `approvedById`, `internalNotes`).

### 3.3 Dedicated PostgreSQL RLS Contexts

Two new narrow system/public RLS contexts are added to `PrismaService.withRlsContext` (and to `rls-context.guardrail.spec.ts` allowlist + `rls-snapshot.e2e-spec.ts` + `SECURITY.md` §1.1):

1. **`PUBLIC_CONTENT` (`SELECT` only, zero writes):**
   - **Allowed tables (12):** `public_site_settings`, `public_pages`, `public_news_posts`, `public_events`, `public_notices`, `public_gallery_albums`, `public_gallery_items`, `public_downloads`, `public_staff_directory`, `public_testimonials`, `public_job_postings`, `public_media_assets`.
   - **Row-level predicate on every allowed table:**
     - `status = 'PUBLISHED'::"ContentStatus"`
     - `AND "deletedAt" IS NULL`
     - `AND ("publishAt" IS NULL OR "publishAt" <= NOW())`
     - `AND ("unpublishAt" IS NULL OR "unpublishAt" > NOW())`
     - For `public_staff_directory`: `AND "staffConsentGranted" = true`
     - For `public_media_assets`: `AND "isPubliclyServable" = true AND "deletedAt" IS NULL`
   - **Explicitly DENIED (`0` rows via `restrict_sys_select`):** `public_content_versions`, `public_gallery_student_tags`, `public_news_student_tags`, `public_contact_submissions`, `public_career_applications`, and **all 56+ existing SMS tables** (`students`, `guardians`, `staff_profiles`, `users`, `invoices`, `payments`, `exam_results`, `audit_logs`, `parental_consents`, etc.).

2. **`PUBLIC_INBOX_INTAKE` (`INSERT` only, zero reads):**
   - **Allowed tables:**
     - `public_job_postings` (`SELECT` only on `PUBLISHED` + open postings to validate `jobPostingId` FK on career application).
     - `public_contact_submissions` (`INSERT` only via `$executeRaw` without `RETURNING`; zero `SELECT`/`UPDATE`/`DELETE`).
     - `public_career_applications` (`INSERT` only via `$executeRaw` without `RETURNING`; zero `SELECT`/`UPDATE`/`DELETE`).
   - All new tables enforce `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` (`relrowsecurity = true AND relforcerowsecurity = true`), verified by `rls-snapshot.e2e-spec.ts` and negative tests confirming `PUBLIC_CONTENT` and `PUBLIC_INBOX_INTAKE` see zero rows and can write nothing on every pre-existing table.

---

## 4. Content Management & Maker-Checker Governance (SMS Portal)

### 4.1 Role & Permission Model

- **New System Role:** `CONTENT_EDITOR` (`mfaRequired: true`, `isSystem: true`) — can create, edit, upload public media, preview drafts, and submit content for review (`content:create`, `content:read`, `content:update`), but **cannot** publish (`content:publish`) or permanently/soft-delete published items (`content:delete`).
- **Publishers:** `PRINCIPAL` and `SUPER_ADMIN` hold `content:create`, `content:read`, `content:update`, `content:publish`, `content:delete`, `content:manage`.
- **MFA Requirement for Defacement Resilience:** Because `CONTENT_EDITOR`, `PRINCIPAL`, and `SUPER_ADMIN` all enforce `mfaRequired: true`, every authenticated content mutation originates from a TOTP MFA-verified session (`mfaVerified === true` enforced by `JwtAuthGuard` + `ContentService`).

### 4.2 Content Lifecycle & Maker-Checker State Machine

```mermaid
stateDiagram-v2
    [*] --> DRAFT: Create / Edit (Editor, Principal, Super Admin)
    DRAFT --> IN_REVIEW: Submit for Review (submittedById recorded)
    IN_REVIEW --> DRAFT: Request Changes / Reject (reason logged)
    IN_REVIEW --> APPROVED_SCHEDULED: Approve for Future publishAt (publisher != author && publisher != submittedById)
    IN_REVIEW --> PUBLISHED: Publish Now (publisher != author && publisher != submittedById)
    APPROVED_SCHEDULED --> PUBLISHED: Scheduled BullMQ Job (publishAt <= now)
    PUBLISHED --> UNPUBLISHED: Unpublish / Emergency Takedown / Consent Withdrawal
    DRAFT --> PUBLISHED: Emergency Notice ONLY (Principal only + mandatory emergencyReason + high-severity audit)
```

- **Maker-Checker Rule:** For `public_news_posts`, `public_notices`, `public_pages`, `public_events`, `public_downloads`, `public_gallery_albums`, `public_gallery_items`, `public_staff_directory`, `public_testimonials`, `public_job_postings`, and `public_site_settings`:
  - `publisherUserId` **must differ** from `lastEditedById` and `submittedById` (self-approval returns `403 Forbidden`, `MAKER_CHECKER_SELF_APPROVAL_DENIED`).
- **Emergency Notice Exception:** `PRINCIPAL` only may publish an urgent `public_notices` record (`isEmergency = true`) directly with a mandatory `emergencyReason` (minimum 10 characters), bypassing the second-person checker while emitting a high-severity `PUBLIC_CONTENT_EMERGENCY_PUBLISHED` audit log and triggering ops/admin alert notifications.
- **Immutable Version History & One-Click Rollback:**
  - Every `create`, `update`, `submit`, `publish`, `unpublish`, and `rollback` writes an immutable snapshot row into `public_content_versions` (`entityType`, `entityId`, `versionNumber`, `snapshotJson`, `changeSummary`, `actorUserId`, `createdAt`; `UPDATE`/`DELETE` revoked on `sms_app`).
  - One-click rollback restores content from a chosen prior `versionNumber`:
    - If executed by `PRINCIPAL`/`SUPER_ADMIN` as an emergency defacement revert on an already-published item (`rollbackMode: 'IMMEDIATE_PUBLISH'` requires `PRINCIPAL` or distinct checker from the defacing edit), it creates a new version, restores the prior snapshot, purges CDN/ISR cache, and logs `PUBLIC_CONTENT_ROLLBACK`.
    - Otherwise, rollback creates a new `IN_REVIEW` or `DRAFT` version for standard Maker-Checker publish.

### 4.3 Rich Text & XSS Defense-in-Depth

- Content bodies (`bodyEn`, `bodyHi`) are stored as restricted Markdown / rich text validated by Zod (`max 32,000` chars) and sanitized using the maintained **`sanitize-html`** library (exact-pinned in `@sms/shared`) on **both write** (`ContentSanitizerService`) **and render** (`apps/site` & `apps/web` preview):
  - **Mandatory ESLint & Render Defense:** Both `apps/web` ([eslint.config.mjs](../apps/web/eslint.config.mjs)) and `apps/site` enforce `no-restricted-syntax` banning `JSXAttribute[name.name='dangerouslySetInnerHTML']`. Rich text is rendered via safe structured AST/React nodes or strictly render-time sanitized HTML wrapper verified by stored-XSS unit and Playwright tests (Phase D).
  - **Allowed tags:** `p`, `h2`, `h3`, `h4`, `ul`, `ol`, `li`, `blockquote`, `strong`, `em`, `code`, `pre`, `a`, `img`, `table`, `thead`, `tbody`, `tr`, `th`, `td`, `br`, `hr`.
  - **Forbidden tags/attributes:** zero `<script>`, `<iframe>`, `<object>`, `<embed>`, `<svg>`, `<style>`, `on*` event attributes, or inline `style=` attributes.
  - **Link scheme allowlist:** `http`, `https`, `mailto`, `tel` (plus safe relative `/...` paths); all external `http(s)` links automatically receive `rel="noopener noreferrer"`.
  - **Image source allowlist:** `<img>` `src` is permitted **only** when matching the school's own public media asset path (`/api/v1/public-content/media/...` or configured public media origin); arbitrary external image URLs and `data:`/`javascript:` URIs are stripped.

### 4.4 Secure Media & Upload Pipeline

Reuses `apps/api`'s hardened upload controls:
1. Authenticated staff request presigned PUT upload URL (`POST /api/v1/content/media/presign`) with declared MIME (`image/jpeg`, `image/png`, `image/webp`, `application/pdf`), max size (`5 MB` images, `15 MB` PDFs), and mandatory `altEn` / `altHi` (for images).
2. Server assigns randomized UUID object key under `private/public-media-originals/<uuid>.<ext>` in private bucket `sms-documents`.
3. On upload completion (`POST /api/v1/content/media/:id/finalize`):
   - Stream/inspect object magic bytes against declared MIME (SVG is **strictly rejected** for public uploads to prevent stored XSS).
   - Scan via `MalwareScannerService` (ClamAV TCP `3310`, failing closed `503` in production if ClamAV is unavailable).
   - Images: re-encode via `sharp` (destroying all EXIF, GPS, camera serials, XMP, and IPTC metadata) and generate responsive variants (`320w.webp`, `640w.webp`, `1280w.webp`, `640w.jpg`, `og.jpg` `1200x630`).
   - PDFs (`public_downloads` & resumes): strip `/Info`, XMP metadata, and embedded JavaScript actions/annotations via `stripUploadMetadata` + ClamAV malware scan; reject encrypted/active PDFs.
   - Originals remain strictly in private storage; only stripped variants are marked `isPubliclyServable` when attached to published, consent-cleared content.

---

## 5. Children's Data & Privacy Controls (DPDP Act, 2023)

1. **Default Anonymous / Group Imagery:** `public_gallery_items.subjectType` defaults to `ANONYMOUS_GROUP` / `CAMPUS_EVENT` (`containsIdentifiableMinor = false`), discouraging identifiable student photos unless necessary and consented.
2. **Mandatory Verifiable Parental Consent Check:**
   - Tagging a student (`public_gallery_student_tags` or `public_news_student_tags`) or setting `containsIdentifiableMinor = true` requires linking the specific `studentId`(s) in the portal CMS UI.
   - At **both** tag/upload finalization **and** publish time, `ContentConsentService` queries `parental_consents` and verifies an active `purpose = 'MEDIA_COMMUNICATION'`, `status = 'GRANTED'`, `withdrawnAt IS NULL` record exists for **every** tagged student. Publishing is blocked (`422 Unprocessable Entity` / `CONSENT_REQUIRED`) if any tagged student lacks active consent.
   - Portal Gallery UI displays live consent badge (`CONSENTED`, `PENDING_CONSENT`, `CONSENT_WITHDRAWN`, `ANONYMOUS_GROUP`) on every item.
3. **Publish-Time PII / Student-Name / Class-Detail Text Check:**
   - Before submission/publish, `ContentPiiScannerService` invokes the zero-argument `SECURITY DEFINER` function `public.sms_content_pii_scan_terms()` (`SET search_path = public, pg_temp`, `EXECUTE` granted solely to `sms_app` under `SYSTEM_CONTENT_PII_SCAN`, returning strictly `{ kind, label }` student names and class labels — never `dob`, `admissionNumber`, phone, email, or other tables). Direct table queries on `students`, `class_sections`, `grade_levels`, or portal tables under `SYSTEM_CONTENT_PII_SCAN` return `0` rows.
   - Matches block publishing by default (`PII_SCAN_MATCH_DETECTED`) and flag the matched terms for review; `PRINCIPAL` may override false positives only with explicit `acknowledgePiiReview = true` (audit-logged), while unconsented student matches remain blocked.
4. **Synchronous Transactional Unpublish on Consent Withdrawal / Erasure (+ Async CDN/ISR Purge):**
   - When `PrivacyService.withdrawConsent` (`purpose === 'MEDIA_COMMUNICATION'`) or `PrivacyService.executeDsar` (erasure) runs, it **synchronously inside the same PostgreSQL transaction** transitions all tagged `public_gallery_items` and `public_news_posts` (and exclusively linked `public_media_assets`) to `status = 'UNPUBLISHED'`, `unpublishedReason = 'PARENTAL_CONSENT_WITHDRAWN'`, `isPubliclyServable = false`, writes `public_content_versions`, and records `AuditLog` (`PUBLIC_CONTENT_CONSENT_AUTO_UNPUBLISH`).
   - Because `PUBLIC_CONTENT` RLS exposes only `status = 'PUBLISHED'` and `isPubliclyServable = true`, affected items stop being returned by the public API **immediately**, even if Redis or the async purge worker is broken.
   - Only the **CDN / ISR purge** (`public-content-purge` BullMQ queue) runs asynchronously after commit, with exponential retries, takedown confirmation, and `PUBLIC_CONTENT_PURGE_FAILED` alert on failure.
   - **Limitation & Short Cache Lifetime:** Once an image has been served and downloaded or scraped by third parties, it cannot be recalled from external caches/devices. To minimize exposure windows, identifiable minor media is served with short `Cache-Control: public, max-age=30, s-maxage=60, must-revalidate` rather than long-lived immutable caching.
5. **Staff Directory Consent & Contact Minimization:**
   - `public_staff_directory` requires `staffConsentGranted = true` and `consentRecordedAt`.
   - Validation rejects personal mobile numbers (`+91...` / 10-digit patterns in bio/contact) and restricts `officialEmail` to configured school domain role aliases.
6. **Privacy Notice, Terms, Accessibility & Cookieless Analytics:**
   - Dedicated bilingual pages (`/privacy`, `/terms`, `/accessibility`) include Grievance Officer / DPO contact fields populated from `public_site_settings` and `[LEGAL REVIEW PLACEHOLDER]` markers on legal clauses awaiting counsel sign-off.
   - Default analytics posture is **cookieless, privacy-friendly, zero cross-site tracking, and zero analytics scripts on admissions/child-oriented flows** — avoiding non-essential cookie banners entirely unless the school later opts into non-essential analytics (in which case an explicit consent banner is required).

---

## 6. Public Website Pages, Forms & Search (`apps/site`)

### 6.1 App Router Pages (`apps/site/src/app/[locale]/...`, `en` & `hi`)

| Route | Content Source | Key Features |
| --- | --- | --- |
| `/` | `site-settings`, `news`, `events`, `notices`, `testimonials` | Hero, key highlights, upcoming events, latest notices, quick links (`Apply`, `Portal Login`), `EducationalOrganization` JSON-LD |
| `/about` | `pages/about`, `staff-directory` | Vision, mission, school history, leadership messages, consented leadership directory |
| `/academics` | `pages/academics`, `downloads` | Curriculum overview by grade band, board affiliation placeholder, academic calendar link |
| `/admissions` | `pages/admissions-info`, `downloads` | Process steps, fee structure overview, dates, FAQs, link to Apply & Status Lookup |
| `/admissions/apply` | Existing `GET/POST /api/v1/admissions/public/*` | CAPTCHA challenge, OTP-verified guardian email/phone consent, DPDP notice, enquiry submission -> reference number |
| `/admissions/status` | Existing `POST /api/v1/admissions/public/status` | Reference number + guardian contact second-factor lookup with uniform miss state |
| `/facilities` | `pages/facilities`, `gallery/albums` | Campus infrastructure, labs, library, sports, transport overview |
| `/gallery` & `/gallery/[slug]` | `gallery/albums`, `gallery/albums/:slug` | Consent-cleared albums, responsive images, captions (`en`/`hi`), lightbox with keyboard navigation |
| `/news` & `/news/[slug]` | `news`, `events` | Filterable news feed + interactive month calendar view for school events (`Event` JSON-LD) |
| `/notices` | `notices` | Searchable/filterable public circulars with priority/emergency badge and download links |
| `/downloads` | `downloads` | Prospectus, academic calendar, mandatory public disclosures, printable forms |
| `/careers` | `careers` + `POST /api/v1/public-inbox/careers/apply` | Open positions list + application form with resume upload (PDF/DOCX -> ClamAV + metadata scrub) |
| `/contact` | `site-settings` + `POST /api/v1/public-inbox/contact` | Contact form (CAPTCHA + honeypot + rate limit) + official address/hours + click-to-load map placeholder (zero third-party scripts by default) |
| `/search` | `GET /api/v1/public-content/search` | Full-text search strictly over published public content (`en`/`hi`) |
| `/privacy`, `/terms`, `/accessibility` | `pages/*` + `site-settings` | DPDP privacy notice (`[LEGAL REVIEW PLACEHOLDER]`), Grievance Officer contact, Terms, WCAG 2.1 AA accessibility statement |
| `not-found.tsx` / `error.tsx` | Static + `site-settings` | Accessible bilingual 404 and 500 error pages |

### 6.2 Admissions & Portal Handoff

- **No Login Form on `apps/site`:** Header/Footer/Admissions pages provide a clearly labeled **"School Portal Login (Parents / Students / Staff)"** external link to `https://app.<school-domain>/login`, plus plain-language explanations that fee payments, report cards, attendance, and homework are available exclusively inside the authenticated portal.
- **Admissions Reuse:** `/admissions/apply` and `/admissions/status` call the existing `/api/v1/admissions/public/*` endpoints directly without duplicating enquiry tables or OTP/CAPTCHA logic.

### 6.3 Contact & Careers Inbox (`apps/api/src/modules/public-inbox`)

- Public `POST` endpoints require `CaptchaProvider` verification, honeypot field (`website_url` must be empty; silent 202/200 discard or uniform validation error on bot fill), strict Zod input length bounds, CRLF/NUL header-injection rejection (`containsCrLfOrNull`), and Redis per-IP throttling (`5 req / 10 min`).
- Resume uploads for `/careers` use presigned private S3 upload + `MalwareScannerService` (ClamAV fail-closed) + PDF metadata scrub; stored in `sms-documents` under `public-inbox-resumes/<uuid>`.
- Submissions are written under `PUBLIC_INBOX_INTAKE` (`INSERT`-only via `$executeRaw` without `RETURNING`), trigger an email notification to the school's configured official inbox alias via `MailTransportService` (containing submission type and portal link — **zero PII or message bodies in logs**), and are triaged inside the SMS portal under named-role `public_inbox` RBAC (`PRINCIPAL`, `SUPER_ADMIN`, `ADMISSIONS` for careers) + `FORCE ROW LEVEL SECURITY`.
- **Retention, Deletion Jobs & DSAR Inclusion:** Contact submissions retain for `CONTACT_INBOX_RETENTION_DAYS` (`180` days) and career applications for `CAREER_INBOX_RETENTION_DAYS` (`365` days). Automated `RetentionService` / BullMQ retention jobs purge expired records (and delete orphaned private resume S3 objects) via dry-run-safe execution, and `PrivacyService` includes matching `public_contact_submissions` and `public_career_applications` (matched by verified email/phone) in both DSAR Export and DSAR Erasure/Anonymization flows.

---

## 7. Security Headers, SEO, Performance & Accessibility

### 7.1 `apps/site` Edge Middleware & Security Headers

Every response from `apps/site` emits:
- `Content-Security-Policy`: per-request cryptographic nonce (`script-src 'self' 'nonce-<nonce>'`, zero `'unsafe-eval'`), `style-src 'self' 'unsafe-inline'` (or nonce), `img-src 'self' <PUBLIC_API_ORIGIN_OR_CDN> data:`, `font-src 'self'`, `connect-src 'self' <PUBLIC_API_ORIGIN>`, `frame-src 'none'` (click-to-load map opens external link or explicitly opt-in frame only on user click if configured), `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`.
- `Strict-Transport-Security: max-age=31536000; includeSubDomains` (in production)
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()`
- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Resource-Policy: same-origin` (while `apps/api` sets `Cross-Origin-Resource-Policy: cross-origin` exclusively on `GET /api/v1/public-content/media/*` so `www.<domain>` can embed images from `api.<domain>` cleanly).

### 7.2 Bundle & Secret Hygiene

- `apps/site` may only read `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_PORTAL_URL`, `NEXT_PUBLIC_PUBLIC_API_URL`, `NEXT_PUBLIC_CAPTCHA_PROVIDER`, `NEXT_PUBLIC_CAPTCHA_SITE_KEY` (public site key only), and `NEXT_PUBLIC_DEFAULT_LOCALE`.
- Server-only `REVALIDATION_SECRET` is never prefixed with `NEXT_PUBLIC_`.
- CI runs `gitleaks` plus a built-bundle scanner asserting zero secret patterns and zero unexpected `NEXT_PUBLIC_*` variables in `.next/static`.

### 7.3 SEO, Performance & WCAG 2.1 AA Targets

- **SEO:** `sitemap.xml` (dynamically generated from published slugs with `en`/`hi` alternates), `robots.txt` (disallowing `/api/`), canonical URLs + `hreflang="en"` / `hreflang="hi"` / `hreflang="x-default"`, Open Graph metadata, JSON-LD (`EducationalOrganization`, `Event`, `BreadcrumbList`).
- **Performance Budget:** Lighthouse Mobile >= **90** across Performance, Accessibility, Best Practices, and SEO on key pages (`/en`, `/hi`, `/en/admissions`, `/en/news`, `/en/contact`); `next/font` self-hosted subsetted Latin + Devanagari fonts (eliminating external font network hops and CLS); responsive `next/image` `sizes` with explicit width/height.
- **Accessibility:** WCAG 2.1 AA verified via `@axe-core/playwright` on every page in both `en` and `hi`; skip-to-main link; visible focus indicators; semantic landmarks (`header`, `nav`, `main`, `footer`); `lang="en"` / `lang="hi"` properly set on `<html>` and mixed-language spans; full keyboard navigation for mobile drawer, calendar, and gallery lightbox.

---

## 8. Data Model Summary

The full schema specification is documented in [docs/ERD.md §3.J](ERD.md#j-public-website-cms--public-inbox). Summary of new tables (all UUIDv4 PKs, `FORCE ROW LEVEL SECURITY`):

1. `public_site_settings` — singleton bilingual school profile, official contacts, social links, legal/grievance officer info, Maker-Checker status & version tracking.
2. `public_pages` — bilingual CMS pages (`slug`, `pageType`, `titleEn/Hi`, `summaryEn/Hi`, sanitized `bodyEn/Hi`, SEO metadata, workflow status, Maker-Checker fields, `publishAt`, `deletedAt`).
3. `public_news_posts` — bilingual news articles with cover media FK, `unpublishedReason`, `searchVector`, workflow/Maker-Checker fields.
4. `public_events` — bilingual calendar events (`startsAt`, `endsAt`, `locationEn/Hi`, `category`, `isAllDay`, `searchVector`, workflow/Maker-Checker fields).
5. `public_notices` — bilingual public circulars (`noticeNumber`, `category`, `isEmergency`, `emergencyReason`, optional `attachmentDownloadId`, `searchVector`, workflow/Maker-Checker fields).
6. `public_gallery_albums` — bilingual albums (`slug`, `titleEn/Hi`, `descriptionEn/Hi`, `eventDate`, `coverMediaId`, workflow/Maker-Checker fields).
7. `public_gallery_items` — media item inside album (`mediaAssetId`, `captionEn/Hi`, `subjectType`, `containsIdentifiableMinor`, `unpublishedReason`, `sortOrder`, workflow/Maker-Checker fields).
8. `public_gallery_student_tags` — **private CMS join table** linking `public_gallery_items` to `students` for DPDP consent enforcement (never readable by `PUBLIC_CONTENT`).
9. `public_news_student_tags` — **private CMS join table** linking `public_news_posts` to `students` for DPDP consent enforcement (never readable by `PUBLIC_CONTENT`).
10. `public_downloads` — bilingual downloadable documents (`slug`, `category`, `titleEn/Hi`, `descriptionEn/Hi`, `mediaAssetId`, `academicYearLabel`, `searchVector`, workflow/Maker-Checker fields).
11. `public_staff_directory` — public-consented staff directory (`staffProfileId` optional internal FK never exposed in DTO, `displayNameEn/Hi`, `roleTitleEn/Hi`, `departmentEn/Hi`, `bioEn/Hi`, `officialEmail`, `photoMediaId`, `staffConsentGranted`, `consentRecordedAt`, `sortOrder`, workflow/Maker-Checker fields).
12. `public_testimonials` — published testimonials (`quoteEn/Hi`, `attributionName`, `attributionRoleEn/Hi`, `consentRecorded`, `sortOrder`, workflow/Maker-Checker fields).
13. `public_job_postings` — careers openings (`slug`, `titleEn/Hi`, `departmentEn/Hi`, `employmentType`, `descriptionEn/Hi`, `closingDate`, `searchVector`, workflow/Maker-Checker fields).
14. `public_media_assets` — uploaded media & PDFs (`originalObjectKey` private, `variantsJson` public keys, `mimeType`, `sha256`, `width`, `height`, `altEn/Hi`, `scanStatus`, `isPubliclyServable`, `uploadedById`, `deletedAt`).
15. `public_content_versions` — **immutable** (`REVOKE UPDATE, DELETE` from `sms_app`) version history across all CMS entities for one-click rollback and defacement forensics.
16. `public_contact_submissions` — contact form inbox (`ticketNumber`, `senderName`, `senderEmail`, `senderPhone`, `subject`, `message`, `status`, `assignedToId`, `internalNotes`, `ipHash`, `retentionExpiresAt`, `deletedAt`).
17. `public_career_applications` — careers applications (`applicationCode`, `jobPostingId`, `applicantName`, `applicantEmail`, `applicantPhone`, `coverNote`, `resumeObjectKey`, `resumeSha256`, `status`, `reviewedById`, `retentionExpiresAt`, `deletedAt`).

---

## 9. Decisions Required From the School

Before production go-live of `apps/site`, school leadership must confirm and sign off on:

| Decision ID | Topic | Options / Action Needed |
| --- | --- | --- |
| `WEB-DEC-1` | **Public & Portal Subdomains** | Confirm DNS domains (recommended: `www.<school-domain>` for `apps/site`, `app.<school-domain>` for `apps/web`, `api.<school-domain>` for `apps/api`) and configure `CAA` + `DNSSEC`. |
| `WEB-DEC-2` | **School Branding & Visual Identity** | Provide official high-resolution school logo, emblem/favicon, school colors, motto (`en`/`hi`), affiliation/UDISE numbers, and official address/hours. |
| `WEB-DEC-3` | **Content Owners & Publisher Roles** | Designate staff for `CONTENT_EDITOR` (authoring/drafting) and `PRINCIPAL` / `SUPER_ADMIN` (Maker-Checker publishing) and enforce mandatory TOTP MFA enrollment. |
| `WEB-DEC-4` | **Student Photo Consent Operational SOP** | Confirm workflow for collecting DPDP `MEDIA_COMMUNICATION` parental consent before photographing events and process for handling guardian withdrawal requests. |
| `WEB-DEC-5` | **Official Role-Based Contacts** | Provision non-personal role email aliases (`info@`, `admissions@`, `careers@`, `grievance@`, `principal@`) for directory listings and inbox notifications. |
| `WEB-DEC-6` | **Website Analytics Choice** | Confirm default **cookieless / zero-analytics** posture (recommended for DPDP simplicity) or approve a privacy-first cookieless tool; non-essential cookies trigger mandatory cookie consent banner requirements. |
| `WEB-DEC-7` | **Legal Text Sign-Off (`[LEGAL REVIEW PLACEHOLDER]`)** | Have legal counsel review and replace placeholders on `/privacy`, `/terms`, `/accessibility`, and the admissions DPDP consent notice. |
| `WEB-DEC-8` | **Registrar, DNS, CDN, Hosting & GitHub MFA + Locks** | Enforce hardware/TOTP MFA on domain registrar, DNS provider, CDN, hosting platform, and GitHub org/repo accounts; enable **registrar transfer lock** (`clientTransferProhibited`). |
| `WEB-DEC-9` | **Two Independent Administrators & Offline Recovery** | Maintain a minimum of **two** independent administrators on registrar/DNS/CDN/hosting/GitHub and at least **two** eligible MFA-verified SMS publishers (`PRINCIPAL`/`SUPER_ADMIN`); store offline recovery codes in sealed physical/offline custody. |
| `WEB-DEC-10` | **DNS Security (`CAA` & `DNSSEC`)** | Enable `DNSSEC` on the authoritative zone and publish strict `CAA` records restricting certificate issuance to approved CAs only. |
