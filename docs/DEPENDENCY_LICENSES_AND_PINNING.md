# Dependency Licenses & Version Pinning Audit

## 1. Version Pinning Policy

To guarantee deterministic supply-chain builds and prevent accidental floating semver upgrades across environments:
1. **Exact Manifest Pinning:** Every external npm dependency and devDependency across [package.json](../package.json), [apps/api/package.json](../apps/api/package.json), [apps/web/package.json](../apps/web/package.json), and [packages/shared/package.json](../packages/shared/package.json) is pinned to an exact version (`X.Y.Z`, zero `^` or `~` ranges). Workspace internal links remain `workspace:*`.
2. **Exact Overrides & Lockfile Enforcement:** Transitive security overrides (`effect: "3.22.6"`, `postcss: "8.5.34"`) in [pnpm-workspace.yaml](../pnpm-workspace.yaml) are exact-pinned, and CI / Docker builds enforce `pnpm install --frozen-lockfile`.
3. **Automated Guardrail:** [dependency-policy.spec.ts](../apps/api/src/common/config/dependency-policy.spec.ts) fails CI if any workspace `package.json` introduces unpinned range prefixes (`^`, `~`, `*`, `>=`, `latest`) or unapproved overrides.
4. **Toolchain Pinning:** `.nvmrc` pins Node.js (`26.3.1`), root `package.json` declares `"packageManager": "pnpm@11.8.0"`, Dockerfiles target `node:26-alpine`, and [.github/workflows/ci.yml](../.github/workflows/ci.yml) pins `gitleaks` release binary `8.30.1`. *(Remaining infra image/action SHA pinning belongs in the Phase 4 Item 5 deployment guide.)*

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

## 3. Vulnerability Audit Status (`pnpm audit --audit-level=high`)
- Strict `pnpm audit --audit-level=high` runs in CI without `|| true`.
- Current output: `3 vulnerabilities found (2 low | 1 high (1 ignored))`, exited `0`:
  - **Explicitly Exempted in `pnpm-workspace.yaml` (`auditConfig.ignoreGhsas`):** `GHSA-ggr8-5vv4-36mx` (`deepmerge-ts <8.0.0`, transitive CLI/config dependency inside `@prisma/config@6.19.3`, not used in untrusted runtime request handling; upgrading Prisma 6 → 7 is a separate major migration).
