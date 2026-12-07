# Monorepo Folder Structure

```text
school-management-system/
├── .github/
│   ├── workflows/
│   │   └── ci.yml                       # Lint, typecheck, unit/API/E2E tests, pnpm audit
│   └── dependabot.yml                   # Automated dependency & security updates
├── .husky/
│   ├── pre-commit                       # lint-staged (ESLint + Prettier)
│   └── commit-msg                       # commitlint (Conventional Commits)
├── apps/
│   ├── api/                             # NestJS modular REST API + BullMQ workers
│   │   ├── prisma/
│   │   │   ├── schema.prisma            # PostgreSQL schema
│   │   │   ├── migrations/              # Versioned Prisma + custom RLS SQL migrations
│   │   │   └── seed.ts                  # Demo seed data for all 9 roles
│   │   ├── src/
│   │   │   ├── main.ts                  # Bootstrap, Helmet, CORS, Cookies, Swagger, Pino
│   │   │   ├── app.module.ts
│   │   │   ├── common/
│   │   │   │   ├── config/              # Zod-validated env config
│   │   │   │   ├── crypto/              # AES-256-GCM field encryption + HMAC blind index
│   │   │   │   ├── decorators/          # @Public(), @CheckPolicies(), @CurrentUser()
│   │   │   │   ├── filters/             # Global RFC 7807 exception filter
│   │   │   │   ├── guards/              # JwtAuthGuard, PoliciesGuard, CsrfGuard
│   │   │   │   ├── interceptors/        # AuditLogInterceptor, RequestIdInterceptor
│   │   │   │   ├── pipes/               # ZodValidationPipe
│   │   │   │   ├── prisma/              # PrismaService + RLS transaction helper
│   │   │   │   ├── redis/               # Redis client + rate-limit store
│   │   │   │   └── storage/             # S3 / MinIO presigned URL service
│   │   │   ├── modules/
│   │   │   │   ├── auth/                # Login, refresh rotation, MFA TOTP, lockout
│   │   │   │   ├── users/               # User CRUD, profile, sessions
│   │   │   │   ├── roles/               # Data-driven roles & permissions + CASL ability factory
│   │   │   │   ├── academics/           # Years, terms, grades, sections, subjects, timetable
│   │   │   │   ├── admissions/          # Enquiries, applications, onboarding workflow
│   │   │   │   ├── students/            # Profiles, guardians, enrollments, documents
│   │   │   │   ├── staff/               # Staff profiles & class-subject assignments
│   │   │   │   ├── attendance/          # Daily/period sessions, bulk entry, absent alerts
│   │   │   │   ├── exams/               # Exams, marks, grading, PDF report cards
│   │   │   │   ├── fees/                # Fee structures, invoices, payments, PDF receipts
│   │   │   │   ├── library/             # Catalog, copies, loans, returns, fines
│   │   │   │   ├── communications/      # Announcements, BullMQ email/SMS/in-app workers
│   │   │   │   ├── reports/             # Role-scoped dashboard KPIs & CSV/PDF exports
│   │   │   │   ├── audit/               # Immutable audit log query & streaming
│   │   │   │   ├── privacy/             # DSAR export & erasure/anonymization
│   │   │   │   └── health/              # /health/live & /health/ready
│   │   └── test/                        # Supertest integration & RBAC security specs
│   └── web/                             # Next.js App Router frontend
│       ├── messages/
│       │   ├── en.json                  # English translations
│       │   └── hi.json                  # Hindi translations
│       └── src/
│           ├── app/
│           │   ├── [locale]/
│           │   │   ├── (auth)/          # Login, MFA challenge, forgot password
│           │   │   └── (dashboard)/     # Role-aware shell + feature routes
│           │   │       ├── admin/       # Users, roles/permissions matrix UI, audit logs
│           │   │       ├── academics/   # Academic years, classes, timetable
│           │   │       ├── admissions/  # Enquiries, applications pipeline
│           │   │       ├── students/    # Directory, profile, documents
│           │   │       ├── staff/
│           │   │       ├── attendance/  # Bulk attendance marking & parent view
│           │   │       ├── exams/       # Marks entry & report card downloads
│           │   │       ├── fees/        # Fee structures, invoices, online pay, receipts
│           │       │       ├── library/     # Books, circulation, fines
│           │       │       └── notices/     # Announcements & notifications
│           ├── components/
│           │   ├── ui/                  # Accessible shadcn/ui primitives
│           │   ├── layout/              # Sidebar, header, locale switcher, skip-link
│           │   └── shared/              # DataTable, PermissionGate, FileUpload
│           ├── lib/
│           │   ├── api-client.ts        # Fetch wrapper with CSRF header & silent refresh
│           │   ├── auth-context.tsx     # Session + CASL client-side ability helper
│           │   └── query-client.ts      # TanStack Query setup
│           └── e2e/                     # Playwright specs (RBAC, workflows, a11y)
├── packages/
│   ├── shared/                          # @sms/shared: Zod schemas, DTO types, RBAC constants
│   │   └── src/
│   │       ├── permissions/             # Resources, actions, scopes, default matrix
│   │       ├── schemas/                 # Shared Zod validation schemas per module
│   │       └── errors/                  # Canonical error codes & response types
│   └── config/                          # Shared tsconfig, eslint, prettier configs
├── docker/
│   ├── api.Dockerfile
│   ├── web.Dockerfile
│   └── postgres/init.sql                # App DB role setup for RLS enforcement
├── docs/
│   ├── ERD.md
│   ├── PERMISSION_MATRIX.md
│   ├── FOLDER_STRUCTURE.md
│   └── BACKUP_RESTORE.md                # Added in Phase 2/4
├── ARCHITECTURE.md
├── SECURITY.md                          # Added in Phase 2/4
├── CONTRIBUTING.md                      # Added in Phase 2/4
├── README.md
├── docker-compose.yml
├── .nvmrc                               # Node.js version pin (v26.3.1 / LTS)
├── .env.example
├── package.json                         # engines pin + workspace scripts
├── pnpm-workspace.yaml
└── turbo.json
```

### Feature Module Convention (`apps/api/src/modules/<feature>/`)

Each backend module follows the exact clean-architecture layout:

```text
<feature>/
├── <feature>.module.ts
├── <feature>.controller.ts              # HTTP routing, Swagger decorators, @CheckPolicies, Zod pipes
├── <feature>.service.ts                 # Domain rules, CASL subject checks, AuditLog & BullMQ triggers
├── <feature>.repository.ts              # Prisma queries inside RLS context; no business logic
├── dto/                                 # Response serializers & Swagger OpenAPI classes
└── __tests__/
    ├── <feature>.service.spec.ts        # Unit tests
    └── <feature>.rbac.e2e-spec.ts       # Supertest RBAC + ABAC isolation tests
```
