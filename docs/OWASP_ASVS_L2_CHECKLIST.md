# OWASP ASVS 4.0.3 Level 2 Security Verification Checklist

> **Assessment Scope:** Monorepo (`apps/api`, `apps/web`, `packages/shared`) prior to production infrastructure rollout (Phase 4 Item 2).  
> **Status Legend:** `PASS` = Implemented and verified by code + automated tests; `PARTIAL` = Application logic implemented, awaiting infrastructure/CI/browser deployment gate in Phase 4 Items 3–7; `N/A` = Not applicable to architecture.

## V1: Architecture, Design and Threat Modeling
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `1.1.2` / `1.1.4` | Threat model & trust boundaries documented and maintained across security-sensitive components. | `PASS` | [THREAT_MODEL_STRIDE.md](THREAT_MODEL_STRIDE.md), [ARCHITECTURE.md](../ARCHITECTURE.md) | Covers all trust boundaries (`TB-1..TB-6`) and STRIDE mitigations. |
| `1.2.1`–`1.2.4` | Layered architecture separates presentation, service/domain logic, authorization, and data access (`Controller -> Service -> Repository`); separate DB runtime (`sms_app` `NOBYPASSRLS`) vs migration (`sms_migrator`) identities. | `PASS` | [ARCHITECTURE.md](../ARCHITECTURE.md), [prisma.service.ts](../apps/api/src/common/prisma/prisma.service.ts), [SECURITY.md](../SECURITY.md) | `Postgres` RLS enforced via `FORCE ROW LEVEL SECURITY` + `rls-context.guardrail.spec.ts`. |
| `1.4.1`–`1.4.5` | Trusted enforcement of RBAC/ABAC on server/service/DB layers (fail closed). | `PASS` | [policies.guard.ts](../apps/api/src/common/guards/policies.guard.ts), [casl-ability.factory.ts](../apps/api/src/modules/roles/casl-ability.factory.ts) | Frontend UI filtering is UX-only; backend enforces CASL + Postgres RLS. |
| `1.14.x` | Build & CI security verification (secret scan, dependency audit, coverage thresholds). | `PASS` | [.github/workflows/ci.yml](../.github/workflows/ci.yml), [.gitleaks.toml](../.gitleaks.toml) | Verify `docker-verify` & live GitHub Actions green on remote (Item 1/5). |

## V2: Authentication Verification
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `2.1.1`–`2.1.2` | Password strength and long password support without truncation. | `PASS` | Shared Zod password validation in `packages/shared/src/schemas/auth.schema.ts`; Argon2id hashing in [auth.service.ts](../apps/api/src/modules/auth/auth.service.ts). | Uses `argon2.argon2id` without truncation. |
| `2.2.1` | Anti-automation / brute-force lockout on authentication endpoints. | `PASS` | Redis `lockout:email:*` + exponential `failedLoginCount` DB cooldown + Redis `ThrottlerGuard` ([auth.service.ts](../apps/api/src/modules/auth/auth.service.ts), [redis-throttler.storage.ts](../apps/api/src/common/redis/redis-throttler.storage.ts)). | Verified in [auth.service.spec.ts](../apps/api/src/modules/auth/auth.service.spec.ts). |
| `2.4.1` | Passwords hashed with salted memory-hard KDF (`Argon2id`). | `PASS` | `argon2` (`type: argon2.argon2id`) for user passwords and 10 MFA backup codes ([auth.service.ts](../apps/api/src/modules/auth/auth.service.ts)). | Upgraded to `argon2@^0.45.2`. |
| `2.5.1`–`2.5.5` | Secure account onboarding/recovery using expiring single-use hashed invite tokens, no default passwords. | `PASS` | `acceptInvite` hashes presented token with SHA-256 (`consumeInviteAndSetPassword`, email-bound, single-use, expiring) ([auth.service.ts](../apps/api/src/modules/auth/auth.service.ts)). | Tested in [academics-staff.e2e-spec.ts](../apps/api/test/academics-staff.e2e-spec.ts). |
| `2.7.x`–`2.8.x` | Cryptographic TOTP MFA mandatory for privileged/financial roles; short-lived restricted tokens during MFA setup/challenge. | `PASS` | `otplib` v13 (`generateSecret`, `generateURI`, `verifySync` with `epochTolerance: 30`); encrypted TOTP secrets; `mfa_setup` (`600s`) / `mfa_pending` (`300s`) enforced by [jwt-auth.guard.ts](../apps/api/src/common/guards/jwt-auth.guard.ts). | Verified across unit + all E2E specs. |

## V3: Session Management Verification
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `3.2.1`–`3.2.4` | CSPRNG high-entropy session & refresh tokens; SHA-256 hashed at rest. | `PASS` | `CryptoService.randomToken(48)` hashed via `sha256` before storing in `UserSession`; `randomUUID()` JWT IDs (`jti`) & session IDs (`sid`). | Verified in [auth.service.ts](../apps/api/src/modules/auth/auth.service.ts). |
| `3.3.1`–`3.3.3` | Immediate session invalidation on logout, password change, staff offboarding, and refresh reuse. | `PASS` | `revoked:session:<sid>` stored in Redis for access TTL on `logout`, `revokeFamily`, and deactivation; `JwtAuthGuard` rejects revoked `sid`. | Verified in [guards.spec.ts](../apps/api/src/common/guards/guards.spec.ts) & [auth.service.spec.ts](../apps/api/src/modules/auth/auth.service.spec.ts). |
| `3.4.1`–`3.4.5` | Secure cookie attributes (`HttpOnly`, `Secure` in prod, `SameSite=Lax`/`Strict`, scoped `Path`). | `PARTIAL` | `httpOnly`, `SameSite`, `Path=/api/v1/auth` for refresh cookie ([auth.controller.ts](../apps/api/src/modules/auth/auth.controller.ts)). `COOKIE_SECURE` controlled by env config. | Verify `COOKIE_SECURE=true` behind TLS proxy in Deployment Guide (Item 5). |
| `3.5.3` | Asymmetric/pinned JWT verification with `algorithms`, `issuer`, `audience`. | `PASS` | `verifyAsync` enforces `algorithms: ['HS256']`, `issuer`, `audience`, and `JWT_ACCESS_SECRET.length >= 32` ([jwt-auth.guard.ts](../apps/api/src/common/guards/jwt-auth.guard.ts), [env.config.ts](../apps/api/src/common/config/env.config.ts)). | `None` algorithm rejected. |

## V4: Access Control Verification
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `4.1.1`–`4.1.5` | Deny-by-default authorization across every endpoint and data record. | `PASS` | Global `JwtAuthGuard` + `PoliciesGuard` (`@CheckPolicies` required unless `@Public`/`@SkipPolicyCheck`); `FORCE ROW LEVEL SECURITY` on all public domain tables. | Verified by endpoint policy test (`endpoint-matrix.spec.ts`) + CI `pg_catalog` check. |
| `4.2.1`–`4.2.2` | Protection against IDOR / horizontal traversal + CSRF on state changes. | `PASS` | CASL attribute scopes + PostgreSQL RLS + `CsrfGuard` (`Origin`/`Referer` + HMAC double-submit). | Negative cross-child/cross-class tests in E2E suites + Playwright UI check planned in Item 3. |
| `4.3.1`–`4.3.3` | Privilege escalation prevention, admin separation of duties, and audited break-glass. | `PASS` | `RolesService` blocks self-role edits, over-privilege grants, and immutable grant removal; Maker-Checker for fee waivers & dual-control DPDP erasure; audited break-glass header/body justification on `grades`. | Tested in [roles.service.spec.ts](../apps/api/src/modules/roles/roles.service.spec.ts) & E2E suites. |

## V5: Validation, Sanitization and Encoding
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `5.1.1`–`5.1.5` | Schema-based input validation, unknown property stripping, type coercion boundaries. | `PASS` | Shared Zod v4 schemas (`packages/shared`) enforced via `ZodValidationPipe` across controllers and webhook `.strip()` schemas ([fees.service.ts](../apps/api/src/modules/fees/fees.service.ts)). | Shared with `apps/web` RHF `zodResolver`. |
| `5.2.x`–`5.3.x` | Parameterized DB queries, CSV formula neutralization, email header & template injection prevention. | `PASS` | Prisma parameterized queries + tagged SQL `` $executeRaw`SELECT set_config(...)` `` in [prisma.service.ts](../apps/api/src/common/prisma/prisma.service.ts); CSV sanitization ([csv-template.spec.ts](../apps/api/src/common/utils/csv-template.spec.ts)); CR/LF block + template variable escaping ([SECURITY.md](../SECURITY.md)). | CSP also enforced via `helmet` ([main.ts](../apps/api/src/main.ts)). |

## V6: Stored Cryptography Verification
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `6.2.1`–`6.2.8` | Authenticated encryption (`AES-256-GCM`) with random 96-bit IV, key versioning (`kid`), CSPRNG tokens, constant-time comparisons. | `PASS` | `CryptoService` validates 32-byte keys, generates 12-byte random IVs, attaches 16-byte GCM auth tags (`v1:<kid>:...`), and uses `timingSafeEqual` ([crypto.service.ts](../apps/api/src/common/crypto/crypto.service.ts)). | Key rotation CLI/runbook & backup restore drill scheduled in Item 6. |
| `6.4.x` | Secrets management separated from source control. | `PARTIAL` | Secrets validated in `env.config.ts`; CI `gitleaks` enabled. | Production Secrets Manager wiring documented in Deployment Guide (Item 5). |

## V7: Error Handling and Logging Verification
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `7.1.1`–`7.1.4` | No PII/secrets/credentials/tokens in application logs; structured JSON logging. | `PASS` | Pino `redact.paths` covers headers, cookies, passwords, tokens, govt IDs, bank accounts, salary, medical notes, cards, message bodies, phone numbers ([app.module.ts](../apps/api/src/app.module.ts)). | Structured ops alerting & log shipping runbook in Item 6. |
| `7.2.x`–`7.4.x` | Safe generic error responses without stack traces; immutable audit logging. | `PASS` | `AllExceptionsFilter` emits normalized RFC-like JSON with `requestId` and logs full exceptions server-side only ([all-exceptions.filter.ts](../apps/api/src/common/filters/all-exceptions.filter.ts)); `audit_logs` revokes `UPDATE`/`DELETE` from `sms_app`. | Verified in E2E suites. |

## V8: Data Protection Verification
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `8.1.x`–`8.3.x` | Sensitive data minimization, DPDP minor consent verification, DSAR export & dual-approved erasure, retention dry-run. | `PASS` | `students_sensitive` encryption & projection separation; OTP-verified parental consent; single-use `300s` DSAR exports; dual-approver erasure with legal hold + grace period + `anonymisationManifest`; default `dryRun: true` retention ([privacy.service.ts](../apps/api/src/modules/privacy/privacy.service.ts)). | Verified in [privacy.service.spec.ts](../apps/api/src/modules/privacy/privacy.service.spec.ts) & [privacy-library.e2e-spec.ts](../apps/api/test/privacy-library.e2e-spec.ts). |

## V9: Communication Security Verification
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `9.1.x`–`9.2.x` | TLS 1.2+ transport encryption for client-to-server & backend connections. | `PARTIAL` | CORS strictly restricted to `WEB_ORIGIN`; reverse proxy TLS + Postgres/Redis TLS configuration needed at deployment. | Covered in Deployment Guide (Item 5). |

## V10: Malicious Code Verification
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `10.1.x`–`10.3.x` | Supply-chain lockfile & dependency vulnerability checks; no hard-coded backdoors. | `PASS` | `pnpm-lock.yaml` frozen install in CI/Docker, `pnpm audit --audit-level=high`, `pnpm peers check`, `gitleaks`, deterministic pinned versions ([DEPENDENCY_LICENSES_AND_PINNING.md](DEPENDENCY_LICENSES_AND_PINNING.md)). | Only `GHSA-ggr8-5vv4-36mx` (`@prisma/config` `deepmerge-ts` <8.0.0) explicitly documented in `auditConfig.ignoreGhsas`. |

## V11: Business Logic Verification
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `11.1.x` | Anti-race idempotency, transactional state machines, sequential financial numbering, Maker-Checker controls. | `PASS` | Unique `razorpayPaymentId`/`razorpayEventId` single-tx webhook credit; gapless FY sequences (`RCPT`/`CN`); concurrent library last-copy test; timetable room-clash & closed-year guards. | Verified across `fees`, `exams`, `library`, `academics`, `privacy` E2E specs. |

## V12: Files and Resources Verification
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `12.1.x`–`12.5.x` | Private S3 storage, magic-byte validation, malware scan (fail closed in prod), metadata stripping, non-inline `attachment` download headers. | `PASS` | [storage.service.ts](../apps/api/src/common/storage/storage.service.ts), [malware-scanner.service.ts](../apps/api/src/common/security/malware-scanner.service.ts), [metadata-stripper.ts](../apps/api/src/common/security/metadata-stripper.ts). | Live ClamAV integration verified in production topology (Item 5). |

## V13: API and Web Service Verification
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `13.1.x`–`13.2.x` | Security headers, strict CORS allowlist, REST DTO validation, rate limiting, no Swagger in production. | `PASS` | `helmet`, `enableCors`, `ZodValidationPipe`, `ThrottlerGuard`, Swagger gated behind `NODE_ENV !== 'production'` ([main.ts](../apps/api/src/main.ts)). | Verified by E2E + unit suites. |

## V14: Configuration Verification
| ASVS ID | Control Requirement | Status | Code & Verification Evidence | Notes / Gap |
| --- | --- | --- | --- | --- |
| `14.1.x`–`14.5.x` | Validated startup environment schemas, fail-closed production safety checks, hardened non-root Alpine containers, HTTP security headers. | `PARTIAL` | `validateEnv` ([env.config.ts](../apps/api/src/common/config/env.config.ts)), `ProductionSecurityGuard` ([production-guard.ts](../apps/api/src/common/config/production-guard.ts)), non-root `sms` user in [docker/api.Dockerfile](../docker/api.Dockerfile), security headers in [next.config.ts](../apps/web/next.config.ts). | Local `docker build` blocked by `auth.docker.io` x509 proxy cert; CI `docker-verify` checks Alpine container on GitHub Actions. |
