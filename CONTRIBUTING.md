# Contributing Guide

## Development Standards

- **Strict TypeScript:** `strict: true` and `noUncheckedIndexedAccess: true` across all workspaces.
- **Backend Layering:** Keep business logic out of controllers (`Controller -> Service -> Repository`).
- **Security First:**
  - Never expose raw Prisma entities; return explicit projections.
  - Every new NestJS endpoint must declare `@CheckPolicies(...)` (or explicit `@Public()` / `@SkipPolicyCheck()`).
  - Never store plaintext secrets or unencrypted sensitive PII (`govId`, `medicalNotes`, `totpSecret`).
- **Conventional Commits:** Enforced via Husky `commit-msg` hook (`feat:`, `fix:`, `docs:`, `chore:`, `test:`, `refactor:`).

## Local Verification Before Opening a PR

```bash
pnpm build
pnpm lint
pnpm typecheck
pnpm test
```
