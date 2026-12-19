# Dependency Licenses & Version Pinning Audit

## 1. Version Pinning Policy

To guarantee deterministic supply-chain builds and prevent accidental floating semver upgrades across environments:
1. **Exact Manifest Pinning:** Every external npm dependency and devDependency across [package.json](../package.json), [apps/api/package.json](../apps/api/package.json), [apps/web/package.json](../apps/web/package.json), and [packages/shared/package.json](../packages/shared/package.json) is pinned to an exact version (`X.Y.Z`, zero `^` or `~` ranges). Workspace internal links remain `workspace:*`.
2. **Exact Overrides & Lockfile Enforcement:** Transitive security overrides (`effect: "3.22.6"`, `postcss: "8.5.34"`) in [pnpm-workspace.yaml](../pnpm-workspace.yaml) are exact-pinned, and CI / Docker builds enforce `pnpm install --frozen-lockfile`.
3. **Automated Guardrail:** [dependency-policy.spec.ts](../apps/api/src/common/config/dependency-policy.spec.ts) fails CI if any workspace `package.json` introduces unpinned range prefixes (`^`, `~`, `*`, `>=`, `latest`) or unapproved overrides.
4. **Toolchain & Infrastructure Pinning:** `.nvmrc` pins Node.js (`26.3.1`), root `package.json` declares `"packageManager": "pnpm@11.8.0"`, Dockerfiles ([docker/api.Dockerfile](../docker/api.Dockerfile), [docker/web.Dockerfile](../docker/web.Dockerfile)), [docker-compose.yml](../docker-compose.yml), and [.github/workflows/ci.yml](../.github/workflows/ci.yml) pin every Docker base/service image by `@sha256:...` digest, every GitHub Action `uses:` by 40-character commit SHA, and CI verifies `gitleaks v8.30.1`. Dependabot ([.github/dependabot.yml](../.github/dependabot.yml)) checks `npm`, `docker`, and `github-actions` weekly.
5. **Next.js 15.x Backport Status & Upgrade Path:** Verified via `npm view next dist-tags --json` (`2026-12-13`): `15.5.29` is the latest published `15.x` Maintenance LTS patch release (`dist-tags.backport = "15.5.29"`), pinned in [apps/web/package.json](../apps/web/package.json). Per Vercel's Next.js 15 support schedule, security backports for Next.js 15.x remain active through **January 31, 2027**. Planned Next.js 16.x upgrade path before `2027-01-31`: (1) bump `next` + `eslint-config-next` + `react`/`react-dom` together on a dedicated branch, (2) verify `apps/web/src/middleware.ts` (Next 16 `proxy.ts` / async request APIs) against the Playwright E2E + CSP suite, and (3) run Dependabot PR validation before merging.

### 1.1 Backlog: Prisma 7 Migration (`review-by: 2027-03-01`)

- **Dependabot Policy:** [.github/dependabot.yml](../.github/dependabot.yml) ignores `version-update:semver-major` for `prisma` and `@prisma/client` so weekly security/patch updates (`6.19.x`) flow cleanly without auto-merging breaking Prisma 7 PRs.
- **Prisma 7 Spike Findings (`prisma@7.10.1` tested on throwaway spike):**
  1. `prisma@7.x` removes `url = env("DATABASE_URL")` and `directUrl = env("DIRECT_MIGRATION_URL")` from `datasource db` in `prisma/schema.prisma` (`P1012` schema validation failure), moving connection configuration into `prisma.config.ts`.
  2. Runtime client initialization in [PrismaService](../apps/api/src/common/prisma/prisma.service.ts), [seed.ts](../apps/api/prisma/seed.ts), [seed-benchmark.ts](../apps/api/prisma/seed-benchmark.ts), [rotate-encryption-keys.ts](../apps/api/prisma/rotate-encryption-keys.ts), and `reapply-erasure-manifest.ts` must adopt driver adapters (`@prisma/adapter-pg` + `pg.Pool`) alongside coordinated `@prisma/client` `7.x` upgrades.
  3. **Mandatory Merge Gate:** Any Prisma 7 PR must pass the full suite **including** PostgreSQL `pg_policies` / `FORCE ROW LEVEL SECURITY` verification (`apps/api/test/rls-snapshot.e2e-spec.ts`) and single-connection `SET LOCAL` pooling safety (`apps/api/test/rls-pooling.e2e-spec.ts`) with `@prisma/adapter-pg` before merge.
- **Review-By Date:** `2027-03-01`.

### 1.2 Upgrade Notes: `@casl/ability` v7 & Pending Dependabot Review (`argon2`, `tsup`)

- **`@casl/ability` `6.8.4 -> 7.1.4` Compatibility Notes:**
  - Verified against [node_modules `Ability.d.ts` / `RuleIndex.d.ts`](../apps/api/node_modules/@casl/ability/dist/types/Ability.d.ts) and Vitest 5 + Stryker (`92.59%` mutation score on `casl-ability.factory.ts`):
    - **Condition Matching (`@ucast/mongo2js@^2.0.0`):** `createMongoAbility` delegates MongoDB-style query operators (`$eq`, `$in`, plain equality) cleanly via `@ucast/mongo2js` v2. Scope wrappers (`OWN` -> `ownerUserId`, `OWN_CLASSES` -> `teacherScopeUserId`, `OWN_CHILDREN` -> `guardianScopeUserId`) behave identically.
    - **`manage` / `all` Handling:** v7 introduces explicit `anyAction` (`'manage'`) and `anySubjectType` (`'all'`) index options on `RuleIndexOptions`, while `CaslAbilityFactory` continues explicitly filtering out `'all'` grants, mapping `ACTIONS.MANAGE` -> `INTERNAL_MANAGE_ACTION ('sms_manage')`, and blocking `all` subject queries in `can()`.
    - **Field-Level Rules & API Surface:** Per-field rule tracking (`_hasPerFieldRules`, `can(action, subject, field)`, `rulesFor(action, subject, field)`) and `PureAbility` consolidation into `Ability` preserve exact behavior; unit tests in [casl-ability.factory.spec.ts](../apps/api/src/modules/roles/casl-ability.factory.spec.ts) now assert per-field allowance/denial and condition operators directly.
- **Pending Dependabot Review Before Merge:**
  - **`nodemailer` `10.6.7` (`MIT-0`, with `@types/nodemailer` `8.0.2` `MIT`):** Replaces custom raw SMTP socket transport in [mail.provider.ts](../apps/api/src/common/mail/mail.provider.ts). Reviewed & verified: exact-pinned (`X.Y.Z`), permissive `MIT-0` / `MIT` licenses, `0` advisories under `pnpm audit --audit-level=high`, pure Node.js TLS (`minVersion: 'TLSv1.2'`, `requireTLS: true`, strict cert validation, AUTH inside encrypted TLS channel), and CRLF header-injection blocking + `ProductionSecurityGuard` startup checks (`comm-adapters.spec.ts`, `production-guard.spec.ts`).
  - **`argon2` `0.45.2 -> 0.45.3`:** Native C++/N-API binding (`argon2id` password & backup-code hashing). Because local `docker build` is blocked behind proxy (`DC-1`), verify native compilation and runtime execution (`POST /api/v1/auth/login` -> `argon2.verify`) **inside the `node:26-alpine` container via CI `docker-verify` smoke test** before merging, not just locally on macOS.
  - **`tsup` `8.5.1 -> 9.0.0`:** Major bundler upgrade in `packages/shared` (emits CJS + ESM + `.d.ts` / `.d.mts`). Must verify `pnpm --filter @sms/shared build`, downstream `@sms/api` NestJS CJS runtime import, `@sms/web` Next.js ESM/transpilation, and Vitest 5 resolution before merging.
  - **`sanitize-html` `2.19.0` (`MIT`) & `@types/sanitize-html` `2.16.2` (`MIT`):** Exact-pinned in [packages/shared/package.json](../packages/shared/package.json) for server-side write and render-time HTML allowlist sanitization of CMS rich text (`bodyEn`, `bodyHi`, `descriptionEn`, `descriptionHi`). Verified: permissive `MIT` license (`0` prohibited licenses), `0` high/critical advisories under `pnpm audit --audit-level=high`, strict tag/attribute/URI-scheme allowlists with automatic `rel="noopener noreferrer"` on external links and internal-only `/api/v1/public-content/media/` `<img>` enforcement, covered by XSS unit tests (`content-sanitizer.spec.ts`) and Stryker mutation testing (`content-sanitizer.ts`).

---

## 2. Dependency License Audit (`pnpm licenses list --json`)

Inspected **710** resolved package-license records across the monorepo (`pnpm licenses list --json`):

### 2.1 License Distribution Summary
| License Identifier | Package Count | Classification | Disposition |
| --- | --- | --- | --- |
| `MIT` | 585 | Permissive | Approved |
| `Apache-2.0` | 69 | Permissive (explicit patent grant) | Approved |
| `ISC` | 32 | Permissive | Approved |
| `BSD-3-Clause` | 13 | Permissive | Approved |
| `BSD-2-Clause` | 11 | Permissive | Approved |
| `BlueOak-1.0.0` | 3 | Permissive | Approved |
| `MIT AND OFL-1.1` | 2 | Permissive code / Font OFL (`@expo-google-fonts/noto-sans`, `noto-sans-devanagari`) | Approved (fonts embedded in generated PDFs without standalone font resale) |
| `MPL-2.0` | 2 | Weak file-level copyleft (`lightningcss`, `lightningcss-darwin-arm64`) | Approved (dev/build Tailwind CSS bundler only; not shipped in server runtime) |
| `Unlicense` | 2 | Public domain | Approved |
| `Apache-2.0 AND MIT` | 1 | Permissive dual (`@swc/core-darwin-arm64`) | Approved |
| `Python-2.0` | 1 | Permissive (`argparse@2.0.1`) | Approved |
| `PSF-2.0` | 1 | Permissive (`argparse@3.0.4`) | Approved |
| `CC-BY-4.0` | 1 | Attribution (`caniuse-lite`) | Approved (dev build browserlist DB; attribution retained) |
| `0BSD` | 1 | Permissive | Approved |
| `LGPL-3.0-or-later` | 1 | Weak library copyleft (`@img/sharp-libvips-*` native `libvips` binding for `sharp`) | **Approved with condition** (dynamically linked `libvips` shared library; retain LGPL notices and keep dynamic shared-library linkage on Alpine/Linux containers in [docker/api.Dockerfile](../docker/api.Dockerfile)) |

### 2.2 Prohibited Copyleft & Unknown License Check
- **GPL (`GPL-2.0`, `GPL-3.0`) / AGPL (`AGPL-3.0`) / SSPL / Commercial / `UNKNOWN` / `UNLICENSED`:** **0 packages found**.

---

## 3. Vulnerability Audit, Exempted High & Unignored Moderate/Low Plans

- Strict `pnpm audit --audit-level=high` runs in CI without `|| true`.
- Latest `pnpm audit --json` breakdown: **9 total** (`1` high ignored in `pnpm-workspace.yaml`, `6` moderate unignored, `2` low unignored, `0` critical). **Zero advisories exist in production runtime code paths** (`next`, NestJS runtime, `prisma/client`, `argon2`, `sharp`, `@casl/ability`); all 9 are dev/build CLI transitive packages (`@stryker-mutator/*`, `tsup`, `@nestjs/cli`, `@prisma/config`).

### 3.1 Exempted High Advisories (`pnpm.auditConfig.ignoreGhsas`)

| GHSA ID | CVE / Package / Severity | Advisory Description | Why Not Exploitable Here | Review-By Date |
| --- | --- | --- | --- | --- |
| `GHSA-ggr8-5vv4-36mx` | `CVE-2026-40345` · `deepmerge-ts < 8.0.0` · **High** | Recursive stack exhaustion (`RangeError: Maximum call stack size exceeded`) when `deepmerge()` / `deepmergeInto()` merges two records containing cyclic self-references at the same key path. | Only present transitively under dev/build CLI `@prisma/config@6.19.3`; never imported or executed in NestJS/Next.js runtime code or against untrusted HTTP/JSON payloads (JSON cannot represent cyclic object graphs). Upgrading Prisma 6 → 7 is a separate major migration. | `2027-03-01` |

### 3.2 Remaining Unignored Moderate & Low Advisories (6 Moderate, 2 Low)

| GHSA ID | Severity | Package & Vulnerable Range | Dependency Path | Assessment & Remediation Plan |
| --- | --- | --- | --- | --- |
| `GHSA-q8mj-m7cp-5q26` | Moderate | `qs <= 6.15.1` | Dev only: `@stryker-mutator/core > typed-rest-client > qs` | Transitive dependency of Stryker mutation test runner (never bundled in API/Web runtime or Docker production layers). Monitor Dependabot `@stryker-mutator/*` updates and bump when Stryker updates `typed-rest-client` (or override `qs` after verifying Stryker compatibility by `2027-03-01`). |
| `GHSA-x5fp-wj9c-mxmx` | Moderate | `qs <= 6.15.3` | Dev only: `@stryker-mutator/core > typed-rest-client > qs` | Same dev-only Stryker runner transitive chain; no HTTP query parsing in app runtime uses this version of `qs`. Remediate together with `@stryker-mutator/core` / `qs` override by `2027-03-01`. |
| `GHSA-4mjr-xmp4-gh2g` | Moderate | `qs < 6.16.0` | Dev only: `@stryker-mutator/core > typed-rest-client > qs` | Same dev-only Stryker runner transitive chain (`typed-rest-client`). Same remediation batch by `2027-03-01`. |
| `GHSA-6pq8-jhm2-2vcw` | Moderate | `qs <= 6.16.0` | Dev only: `@stryker-mutator/core > typed-rest-client > qs` | Same dev-only Stryker runner transitive chain (`typed-rest-client`). Tracked in Dependabot weekly npm PRs; remediate by `2027-03-01`. |
| `GHSA-g3hv-75wg-m249` | Moderate | `minimatch < 11.0.1` | Dev only: `@stryker-mutator/core > minimatch` | Globbing helper inside Stryker CLI (trusted local repo paths only, never user input). Update with `@stryker-mutator/core` or add exact `minimatch` override after regression check by `2027-03-01`. |
| `GHSA-c859-jr93-m5j4` | Moderate | `minimatch <= 11.0.7` | Dev only: `@stryker-mutator/core > minimatch` | Same dev-only Stryker CLI globbing path; trusted static config patterns only. Same remediation window (`2027-03-01`). |
| `GHSA-g7r4-m6w7-qqqr` | Low | `esbuild < 0.28.1` | Dev/build only: `packages/shared > tsup > esbuild` | Affects `esbuild` local dev HTTP server (not used — `tsup` runs one-shot offline bundling in `pnpm build`). Remediate when bumping `tsup` or replacing build config in `packages/shared` (target `2027-03-01`). |
| `GHSA-3924-r96c-gp9w` | Low | `minimatch <= 11.0.9` | Dev only: `apps/api > @nestjs/cli > minimatch` | Build-time CLI globbing over trusted `tsconfig` / NestJS asset patterns only (never deployed in production runtime image). Remediate on next `@nestjs/cli` patch release via Dependabot (target `2027-03-01`). |
