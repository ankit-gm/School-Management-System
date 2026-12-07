# School Management System (SMS)

Production-grade School Management System with strict Role-Based + Attribute-Based Access Control (CASL + PostgreSQL Row-Level Security), mandatory MFA for privileged/financial roles, AES-256-GCM field-level encryption, and DPDP Act (India) parental consent tracking.

## Tech Stack

- **Monorepo:** `pnpm` workspaces + `turborepo` (Node pinned via `.nvmrc` and `engines`)
- **Frontend (`apps/web`):** Next.js App Router, Tailwind CSS, shadcn-style UI, React Hook Form + Zod, TanStack Query, `next-intl` (`en` & `hi`)
- **Backend (`apps/api`):** NestJS modular architecture (`Controller -> Service -> Repository`), OpenAPI/Swagger, BullMQ + Redis, S3/MinIO presigned URLs
- **Shared (`packages/shared`):** Single source of truth for Zod schemas, RBAC permission matrix constants, and canonical API error codes
- **Database:** PostgreSQL 16 + Prisma ORM + versioned migrations + `FORCE ROW LEVEL SECURITY` (`sms_app` non-owner `NOBYPASSRLS` runtime role vs `sms_migrator` migration role)

## Quick Start (Local)

1. **Copy environment template and generate secrets:**
   ```bash
   cp .env.example .env
   ```
   Update `JWT_ACCESS_SECRET`, `CSRF_SECRET`, `ENCRYPTION_KEYS_JSON` (32-byte base64 AES-256-GCM key), `BLIND_INDEX_HMAC_SECRET`, and database credentials in `.env`.

2. **Start infrastructure (Docker):**
   ```bash
   docker compose up -d
   ```

3. **Install dependencies, run migrations, and seed demo data:**
   ```bash
   pnpm install
   pnpm --filter @sms/shared build
   pnpm --filter @sms/api prisma:migrate:deploy
   pnpm --filter @sms/api prisma:generate
   pnpm --filter @sms/api prisma:seed
   ```

4. **Run apps in development:**
   ```bash
   pnpm dev
   ```
   - Web UI: http://localhost:3000 (supports `/en` and `/hi`)
   - API Swagger Docs: http://localhost:4000/api/docs
   - Health Probes: `GET /api/v1/health/live`, `GET /api/v1/health/ready`

## Demo Accounts (Seeded)

All seeded accounts share the development password `DemoPass!2026`.  
Accounts with `SUPER_ADMIN`, `PRINCIPAL`, and `ACCOUNTANT` roles enforce TOTP MFA (`seed.ts` logs the dev TOTP secret to stdout during seeding).

| Role | Email |
| --- | --- |
| Super Admin | `superadmin@school.local` |
| Principal | `principal@school.local` |
| Academic Coordinator | `coordinator@school.local` |
| Teacher (Grade 5-A) | `teacher@school.local` |
| Teacher (Grade 6-A) | `teacher2@school.local` |
| Accountant | `accountant@school.local` |
| Admissions | `admissions@school.local` |
| Librarian | `librarian@school.local` |
| Parent (Kabir Rao) | `parent@school.local` |
| Student (Kabir Rao) | `student@school.local` |

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md)
- [SECURITY.md](SECURITY.md) (incl. OWASP ASVS Level 2 & DPDP Act compliance)
- [DEFERRED_CHECKS.md](DEFERRED_CHECKS.md) (Docker, GitHub CI, gitleaks & repo protection gates before Phase 4)
- [docs/ERD.md](docs/ERD.md)
- [docs/PERMISSION_MATRIX.md](docs/PERMISSION_MATRIX.md)
- [docs/FOLDER_STRUCTURE.md](docs/FOLDER_STRUCTURE.md)
- [docs/BACKUP_RESTORE.md](docs/BACKUP_RESTORE.md)
- [CONTRIBUTING.md](CONTRIBUTING.md)
