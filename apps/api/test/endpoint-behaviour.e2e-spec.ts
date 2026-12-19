import { INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { ROLE_CODES, type RoleCode } from '@sms/shared';
import cookieParser from 'cookie-parser';
import { createGuardrails, generateSync } from 'otplib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { RedisService } from '../src/common/redis/redis.service';
import { AcademicsController } from '../src/modules/academics/academics.controller';
import { AdmissionsController } from '../src/modules/admissions/admissions.controller';
import { AttendanceController } from '../src/modules/attendance/attendance.controller';
import { AuditController } from '../src/modules/audit/audit.controller';
import { AuthController } from '../src/modules/auth/auth.controller';
import { CommunicationsController } from '../src/modules/communications/communications.controller';
import { ContentController } from '../src/modules/content/content.controller';
import { ExamsController } from '../src/modules/exams/exams.controller';
import { FeesController } from '../src/modules/fees/fees.controller';
import { HealthController } from '../src/modules/health/health.controller';
import { LibraryController } from '../src/modules/library/library.controller';
import { PrivacyController } from '../src/modules/privacy/privacy.controller';
import { PublicContentController } from '../src/modules/public-content/public-content.controller';
import { PublicInboxController } from '../src/modules/public-inbox/public-inbox.controller';
import { ReportsController } from '../src/modules/reports/reports.controller';
import { RolesController } from '../src/modules/roles/roles.controller';
import { SettingsController } from '../src/modules/settings/settings.controller';
import { StaffController } from '../src/modules/staff/staff.controller';
import { StudentsController } from '../src/modules/students/students.controller';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
const DUMMY_UUID = '00000000-0000-4000-8000-000000000099';

const ALL_9_ROLES: RoleCode[] = [
  ROLE_CODES.SUPER_ADMIN,
  ROLE_CODES.PRINCIPAL,
  ROLE_CODES.ACADEMIC_COORDINATOR,
  ROLE_CODES.TEACHER,
  ROLE_CODES.ACCOUNTANT,
  ROLE_CODES.ADMISSIONS,
  ROLE_CODES.LIBRARIAN,
  ROLE_CODES.PARENT,
  ROLE_CODES.STUDENT,
];

const ALL_10_ROLES: RoleCode[] = [...ALL_9_ROLES, ROLE_CODES.CONTENT_EDITOR];

const ALL_STAFF_ROLES: RoleCode[] = [
  ROLE_CODES.SUPER_ADMIN,
  ROLE_CODES.PRINCIPAL,
  ROLE_CODES.ACADEMIC_COORDINATOR,
  ROLE_CODES.TEACHER,
  ROLE_CODES.ACCOUNTANT,
  ROLE_CODES.ADMISSIONS,
  ROLE_CODES.LIBRARIAN,
];

const ALL_STAFF_WITH_EDITOR: RoleCode[] = [...ALL_STAFF_ROLES, ROLE_CODES.CONTENT_EDITOR];
const CMS_EDIT_ROLES: RoleCode[] = [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL, ROLE_CODES.CONTENT_EDITOR];
const CMS_PUBLISH_ROLES: RoleCode[] = [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL];

interface ExpectedEndpointBehaviour {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  access: 'PUBLIC' | 'AUTHENTICATED' | 'ROLES';
  allowedRoles?: RoleCode[];
  /** When true, hit this exact route directly or with safe dummy payload; skip destructive side-effects on shared tokens */
  skipSharedSessionMutation?: boolean;
  requiresBreakGlassForSuperAdmin?: boolean;
}

/**
 * Independently written behavioural table of all 131 controller endpoints x 9 roles.
 * Every endpoint must execute against the live Express + NestJS + Postgres RLS pipeline.
 */
const EXPECTED_ENDPOINT_BEHAVIOURS: ExpectedEndpointBehaviour[] = [
  // Auth (9)
  { method: 'GET', path: '/api/v1/auth/csrf', access: 'PUBLIC' },
  { method: 'POST', path: '/api/v1/auth/login', access: 'PUBLIC', skipSharedSessionMutation: true },
  { method: 'POST', path: '/api/v1/auth/mfa/setup', access: 'AUTHENTICATED', skipSharedSessionMutation: true },
  { method: 'POST', path: '/api/v1/auth/mfa/enable', access: 'AUTHENTICATED', skipSharedSessionMutation: true },
  { method: 'POST', path: '/api/v1/auth/mfa/verify', access: 'AUTHENTICATED', skipSharedSessionMutation: true },
  { method: 'POST', path: '/api/v1/auth/accept-invite', access: 'PUBLIC' },
  { method: 'POST', path: '/api/v1/auth/refresh', access: 'PUBLIC', skipSharedSessionMutation: true },
  { method: 'POST', path: '/api/v1/auth/logout', access: 'AUTHENTICATED', skipSharedSessionMutation: true },
  { method: 'GET', path: '/api/v1/auth/me', access: 'AUTHENTICATED' },

  // Health (3)
  { method: 'GET', path: '/api/v1/health/live', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/health/ready', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/health/metrics', access: 'PUBLIC' },

  // Settings (2)
  { method: 'GET', path: '/api/v1/settings/maker-checker-threshold', access: 'ROLES', allowedRoles: ALL_STAFF_WITH_EDITOR },
  { method: 'PUT', path: '/api/v1/settings/maker-checker-threshold', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL] },

  // Roles (5)
  { method: 'GET', path: '/api/v1/roles', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL] },
  { method: 'GET', path: '/api/v1/roles/permissions/catalog', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL] },
  { method: 'PUT', path: '/api/v1/roles/:id/permissions', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN] },
  { method: 'GET', path: '/api/v1/roles/users', access: 'ROLES', allowedRoles: ALL_10_ROLES },
  { method: 'PUT', path: '/api/v1/roles/users/:userId', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN] },

  // Audit (1)
  { method: 'GET', path: '/api/v1/audit-logs', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL] },

  // Staff (8)
  { method: 'GET', path: '/api/v1/staff', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER, ROLE_CODES.ACCOUNTANT, ROLE_CODES.LIBRARIAN, ROLE_CODES.CONTENT_EDITOR] },
  { method: 'GET', path: '/api/v1/staff/export', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL] },
  { method: 'GET', path: '/api/v1/staff/:id', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER, ROLE_CODES.ACCOUNTANT, ROLE_CODES.LIBRARIAN, ROLE_CODES.CONTENT_EDITOR] },
  { method: 'GET', path: '/api/v1/staff/:id/sensitive', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER, ROLE_CODES.ACCOUNTANT, ROLE_CODES.LIBRARIAN, ROLE_CODES.CONTENT_EDITOR] },
  { method: 'POST', path: '/api/v1/staff', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL] },
  { method: 'PATCH', path: '/api/v1/staff/:id', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL] },
  { method: 'POST', path: '/api/v1/staff/:id/offboard', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL] },
  { method: 'DELETE', path: '/api/v1/staff/:id', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN] },

  // Academics & Timetable (20)
  { method: 'GET', path: '/api/v1/academics/years', access: 'ROLES', allowedRoles: ALL_10_ROLES },
  { method: 'POST', path: '/api/v1/academics/years', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'PATCH', path: '/api/v1/academics/years/:id', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'GET', path: '/api/v1/academics/terms', access: 'ROLES', allowedRoles: ALL_10_ROLES },
  { method: 'POST', path: '/api/v1/academics/terms', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'GET', path: '/api/v1/academics/grade-levels', access: 'ROLES', allowedRoles: ALL_10_ROLES },
  { method: 'POST', path: '/api/v1/academics/grade-levels', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'GET', path: '/api/v1/academics/subjects', access: 'ROLES', allowedRoles: ALL_10_ROLES },
  { method: 'POST', path: '/api/v1/academics/subjects', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'GET', path: '/api/v1/academics/class-sections', access: 'ROLES', allowedRoles: ALL_10_ROLES },
  { method: 'POST', path: '/api/v1/academics/class-sections', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'PATCH', path: '/api/v1/academics/class-sections/:id/class-teacher', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'POST', path: '/api/v1/academics/class-sections/:id/subject-teachers', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'GET', path: '/api/v1/academics/timetable', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER, ROLE_CODES.ADMISSIONS, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },
  { method: 'POST', path: '/api/v1/academics/timetable', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'PATCH', path: '/api/v1/academics/timetable/:id', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'DELETE', path: '/api/v1/academics/timetable/:id', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'GET', path: '/api/v1/academics/substitutions', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER, ROLE_CODES.ADMISSIONS, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },
  { method: 'POST', path: '/api/v1/academics/substitutions', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'DELETE', path: '/api/v1/academics/substitutions/:id', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },

  // Admissions (14)
  { method: 'GET', path: '/api/v1/admissions/public/captcha', access: 'PUBLIC' },
  { method: 'POST', path: '/api/v1/admissions/public/otp/request', access: 'PUBLIC' },
  { method: 'POST', path: '/api/v1/admissions/public/otp/verify', access: 'PUBLIC' },
  { method: 'POST', path: '/api/v1/admissions/public/enquiry', access: 'PUBLIC' },
  { method: 'POST', path: '/api/v1/admissions/public/status', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/admissions/enquiries', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS] },
  { method: 'PATCH', path: '/api/v1/admissions/enquiries/:id/status', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS] },
  { method: 'GET', path: '/api/v1/admissions/applications', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS] },
  { method: 'POST', path: '/api/v1/admissions/applications', access: 'ROLES', allowedRoles: [ROLE_CODES.ADMISSIONS] },
  { method: 'POST', path: '/api/v1/admissions/applications/:id/gov-id', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS] },
  { method: 'POST', path: '/api/v1/admissions/applications/:id/documents', access: 'ROLES', allowedRoles: [ROLE_CODES.ADMISSIONS] },
  { method: 'GET', path: '/api/v1/admissions/applications/:id/documents/:docId/download', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS] },
  { method: 'POST', path: '/api/v1/admissions/applications/:id/review', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS] },
  { method: 'POST', path: '/api/v1/admissions/applications/:id/convert', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS] },

  // Students (10)
  { method: 'GET', path: '/api/v1/students/class-sections', access: 'ROLES', allowedRoles: ALL_10_ROLES },
  { method: 'GET', path: '/api/v1/students', access: 'ROLES', allowedRoles: ALL_9_ROLES },
  { method: 'GET', path: '/api/v1/students/:id', access: 'ROLES', allowedRoles: ALL_9_ROLES },
  { method: 'GET', path: '/api/v1/students/:id/sensitive', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },
  { method: 'POST', path: '/api/v1/students', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS] },
  { method: 'PATCH', path: '/api/v1/students/:id', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.ADMISSIONS] },
  { method: 'DELETE', path: '/api/v1/students/:id', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL] },
  { method: 'POST', path: '/api/v1/students/:id/consents', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.TEACHER, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS, ROLE_CODES.LIBRARIAN, ROLE_CODES.PARENT, ROLE_CODES.STUDENT, ROLE_CODES.CONTENT_EDITOR] },
  { method: 'POST', path: '/api/v1/students/:id/documents/presign', access: 'ROLES', allowedRoles: [ROLE_CODES.ADMISSIONS] },
  { method: 'GET', path: '/api/v1/students/:id/documents/:docId/download', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },

  // Attendance (2)
  { method: 'POST', path: '/api/v1/attendance/bulk', access: 'ROLES', allowedRoles: [ROLE_CODES.TEACHER] },
  { method: 'GET', path: '/api/v1/attendance', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },

  // Exams & Grades (10)
  { method: 'GET', path: '/api/v1/exams/grade-scale', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },
  { method: 'PUT', path: '/api/v1/exams/grade-scale', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'GET', path: '/api/v1/exams', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },
  { method: 'POST', path: '/api/v1/exams', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'POST', path: '/api/v1/exams/results/bulk', access: 'ROLES', allowedRoles: [ROLE_CODES.TEACHER] },
  { method: 'POST', path: '/api/v1/exams/results/:resultId/revise', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'POST', path: '/api/v1/exams/:id/publish', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR] },
  { method: 'GET', path: '/api/v1/exams/:id/results', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },
  { method: 'GET', path: '/api/v1/exams/:id/report-cards', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },
  { method: 'GET', path: '/api/v1/exams/:id/report-cards/:studentId/pdf', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },

  // Fees (15)
  { method: 'GET', path: '/api/v1/fees/structures', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },
  { method: 'POST', path: '/api/v1/fees/structures', access: 'ROLES', allowedRoles: [ROLE_CODES.ACCOUNTANT] },
  { method: 'GET', path: '/api/v1/fees/invoices', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },
  { method: 'POST', path: '/api/v1/fees/invoices', access: 'ROLES', allowedRoles: [ROLE_CODES.ACCOUNTANT] },
  { method: 'POST', path: '/api/v1/fees/invoices/:id/void', access: 'ROLES', allowedRoles: [ROLE_CODES.ACCOUNTANT] },
  { method: 'POST', path: '/api/v1/fees/invoices/:id/razorpay-order', access: 'ROLES', allowedRoles: [ROLE_CODES.ACCOUNTANT, ROLE_CODES.PARENT] },
  { method: 'POST', path: '/api/v1/fees/razorpay/verify-checkout', access: 'ROLES', allowedRoles: [ROLE_CODES.ACCOUNTANT, ROLE_CODES.PARENT] },
  { method: 'POST', path: '/api/v1/fees/webhooks/razorpay', access: 'PUBLIC' },
  { method: 'POST', path: '/api/v1/fees/invoices/:id/payments/manual', access: 'ROLES', allowedRoles: [ROLE_CODES.ACCOUNTANT] },
  { method: 'POST', path: '/api/v1/fees/adjustments', access: 'ROLES', allowedRoles: [ROLE_CODES.ACCOUNTANT] },
  { method: 'POST', path: '/api/v1/fees/adjustments/:id/decide', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACCOUNTANT] },
  { method: 'GET', path: '/api/v1/fees/reconciliation-exceptions', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACCOUNTANT] },
  { method: 'POST', path: '/api/v1/fees/reconciliation-exceptions/:id/resolve', access: 'ROLES', allowedRoles: [ROLE_CODES.ACCOUNTANT] },
  { method: 'POST', path: '/api/v1/fees/reconciliation/run', access: 'ROLES', allowedRoles: [ROLE_CODES.ACCOUNTANT] },
  { method: 'GET', path: '/api/v1/fees/receipts/:receiptId/pdf', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },

  // Communications (9)
  { method: 'GET', path: '/api/v1/communications/announcements', access: 'ROLES', allowedRoles: ALL_9_ROLES },
  { method: 'POST', path: '/api/v1/communications/announcements', access: 'ROLES', allowedRoles: ALL_STAFF_ROLES },
  { method: 'POST', path: '/api/v1/communications/parent-message', access: 'ROLES', allowedRoles: ALL_STAFF_ROLES },
  { method: 'POST', path: '/api/v1/communications/announcements/:id/approve', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL] },
  { method: 'GET', path: '/api/v1/communications/notifications', access: 'AUTHENTICATED' },
  { method: 'PATCH', path: '/api/v1/communications/notifications/:id/read', access: 'AUTHENTICATED' },
  { method: 'GET', path: '/api/v1/communications/preferences', access: 'AUTHENTICATED' },
  { method: 'PATCH', path: '/api/v1/communications/preferences', access: 'AUTHENTICATED' },
  { method: 'POST', path: '/api/v1/communications/webhooks/delivery', access: 'PUBLIC' },

  // Library (10)
  { method: 'GET', path: '/api/v1/library/books', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER, ROLE_CODES.LIBRARIAN, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },
  { method: 'POST', path: '/api/v1/library/books', access: 'ROLES', allowedRoles: [ROLE_CODES.LIBRARIAN] },
  { method: 'POST', path: '/api/v1/library/copies', access: 'ROLES', allowedRoles: [ROLE_CODES.LIBRARIAN] },
  { method: 'GET', path: '/api/v1/library/loans', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.TEACHER, ROLE_CODES.ACCOUNTANT, ROLE_CODES.LIBRARIAN, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },
  { method: 'POST', path: '/api/v1/library/loans', access: 'ROLES', allowedRoles: [ROLE_CODES.LIBRARIAN] },
  { method: 'POST', path: '/api/v1/library/loans/:id/return', access: 'ROLES', allowedRoles: [ROLE_CODES.LIBRARIAN] },
  { method: 'GET', path: '/api/v1/library/fines', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.TEACHER, ROLE_CODES.ACCOUNTANT, ROLE_CODES.LIBRARIAN, ROLE_CODES.PARENT, ROLE_CODES.STUDENT] },
  { method: 'PATCH', path: '/api/v1/library/fines/:id', access: 'ROLES', allowedRoles: [ROLE_CODES.LIBRARIAN] },
  { method: 'POST', path: '/api/v1/library/fines/:id/waive-request', access: 'ROLES', allowedRoles: [ROLE_CODES.LIBRARIAN] },
  { method: 'POST', path: '/api/v1/library/fines/:id/invoice', access: 'ROLES', allowedRoles: [ROLE_CODES.LIBRARIAN] },

  // Privacy (9)
  { method: 'GET', path: '/api/v1/privacy/dsar', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL, ROLE_CODES.TEACHER, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS, ROLE_CODES.LIBRARIAN, ROLE_CODES.PARENT, ROLE_CODES.STUDENT, ROLE_CODES.CONTENT_EDITOR] },
  { method: 'POST', path: '/api/v1/privacy/dsar', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.TEACHER, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS, ROLE_CODES.LIBRARIAN, ROLE_CODES.PARENT, ROLE_CODES.STUDENT, ROLE_CODES.CONTENT_EDITOR] },
  { method: 'POST', path: '/api/v1/privacy/dsar/:id/verify-identity', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.TEACHER, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS, ROLE_CODES.LIBRARIAN, ROLE_CODES.PARENT, ROLE_CODES.STUDENT, ROLE_CODES.CONTENT_EDITOR] },
  { method: 'POST', path: '/api/v1/privacy/students/:studentId/legal-hold', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL] },
  { method: 'POST', path: '/api/v1/privacy/dsar/:id/execute', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL] },
  { method: 'GET', path: '/api/v1/privacy/dsar/:id/export-download', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL, ROLE_CODES.TEACHER, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS, ROLE_CODES.LIBRARIAN, ROLE_CODES.PARENT, ROLE_CODES.STUDENT, ROLE_CODES.CONTENT_EDITOR] },
  { method: 'GET', path: '/api/v1/privacy/consents', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL, ROLE_CODES.TEACHER, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS, ROLE_CODES.LIBRARIAN, ROLE_CODES.PARENT, ROLE_CODES.STUDENT, ROLE_CODES.CONTENT_EDITOR] },
  { method: 'POST', path: '/api/v1/privacy/consents/withdraw', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.TEACHER, ROLE_CODES.ACCOUNTANT, ROLE_CODES.ADMISSIONS, ROLE_CODES.LIBRARIAN, ROLE_CODES.PARENT, ROLE_CODES.STUDENT, ROLE_CODES.CONTENT_EDITOR] },
  { method: 'POST', path: '/api/v1/privacy/retention/run', access: 'ROLES', allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL] },

  // Reports (6)
  { method: 'GET', path: '/api/v1/reports/catalog', access: 'ROLES', allowedRoles: ALL_STAFF_ROLES },
  { method: 'GET', path: '/api/v1/reports/run', access: 'ROLES', allowedRoles: ALL_STAFF_ROLES },
  { method: 'GET', path: '/api/v1/reports/export', access: 'ROLES', allowedRoles: ALL_STAFF_ROLES },
  { method: 'POST', path: '/api/v1/reports/export-jobs', access: 'ROLES', allowedRoles: ALL_STAFF_ROLES },
  { method: 'GET', path: '/api/v1/reports/export-jobs', access: 'ROLES', allowedRoles: ALL_STAFF_ROLES },
  { method: 'GET', path: '/api/v1/reports/export-jobs/:id/download', access: 'ROLES', allowedRoles: ALL_STAFF_ROLES },

  // Public Content (15)
  { method: 'GET', path: '/api/v1/public-content/site-settings', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/pages/:slug', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/news', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/news/:slug', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/events', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/notices', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/gallery/albums', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/gallery/albums/:slug', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/downloads', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/downloads/:slug/file', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/staff-directory', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/testimonials', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/careers', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/search', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-content/media/:publicKey/:variant', access: 'PUBLIC' },

  // Public Inbox (7)
  { method: 'POST', path: '/api/v1/public-inbox/contact', access: 'PUBLIC' },
  { method: 'POST', path: '/api/v1/public-inbox/careers/apply', access: 'PUBLIC' },
  { method: 'GET', path: '/api/v1/public-inbox/contact', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.SUPER_ADMIN] },
  { method: 'PATCH', path: '/api/v1/public-inbox/contact/:id', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL] },
  { method: 'GET', path: '/api/v1/public-inbox/careers', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS, ROLE_CODES.SUPER_ADMIN] },
  { method: 'PATCH', path: '/api/v1/public-inbox/careers/:id', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS] },
  { method: 'GET', path: '/api/v1/public-inbox/careers/:id/resume', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS, ROLE_CODES.SUPER_ADMIN] },

  // Content CMS (34)
  { method: 'GET', path: '/api/v1/content/media', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/media/presign', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/media/:id/finalize', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'PUT', path: '/api/v1/content/site-settings', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/pages', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'PUT', path: '/api/v1/content/pages/:id', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/news', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'PUT', path: '/api/v1/content/news/:id', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/events', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'PUT', path: '/api/v1/content/events/:id', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/notices', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'PUT', path: '/api/v1/content/notices/:id', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/notices/:id/emergency-publish', access: 'ROLES', allowedRoles: [ROLE_CODES.PRINCIPAL] },
  { method: 'POST', path: '/api/v1/content/gallery/albums', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'PUT', path: '/api/v1/content/gallery/albums/:id', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/gallery/items', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'PUT', path: '/api/v1/content/gallery/items/:id', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/downloads', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'PUT', path: '/api/v1/content/downloads/:id', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/staff-directory', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'PUT', path: '/api/v1/content/staff-directory/:id', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/testimonials', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'PUT', path: '/api/v1/content/testimonials/:id', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/job-postings', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'PUT', path: '/api/v1/content/job-postings/:id', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'GET', path: '/api/v1/content/entities/:entityType', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'GET', path: '/api/v1/content/entities/:entityType/:id', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'GET', path: '/api/v1/content/entities/:entityType/:id/versions', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/entities/:entityType/:id/submit', access: 'ROLES', allowedRoles: CMS_EDIT_ROLES },
  { method: 'POST', path: '/api/v1/content/entities/:entityType/:id/reject', access: 'ROLES', allowedRoles: CMS_PUBLISH_ROLES },
  { method: 'POST', path: '/api/v1/content/entities/:entityType/:id/publish', access: 'ROLES', allowedRoles: CMS_PUBLISH_ROLES },
  { method: 'POST', path: '/api/v1/content/entities/:entityType/:id/unpublish', access: 'ROLES', allowedRoles: CMS_PUBLISH_ROLES },
  { method: 'POST', path: '/api/v1/content/entities/:entityType/:id/rollback', access: 'ROLES', allowedRoles: CMS_PUBLISH_ROLES },
  { method: 'DELETE', path: '/api/v1/content/entities/:entityType/:id', access: 'ROLES', allowedRoles: CMS_PUBLISH_ROLES },
];

const ALL_CONTROLLERS = [
  AuthController,
  HealthController,
  SettingsController,
  RolesController,
  AuditController,
  StaffController,
  AcademicsController,
  AdmissionsController,
  StudentsController,
  AttendanceController,
  ExamsController,
  FeesController,
  CommunicationsController,
  LibraryController,
  PrivacyController,
  ReportsController,
  PublicContentController,
  PublicInboxController,
  ContentController,
];

const METHOD_MAP: Record<number, ExpectedEndpointBehaviour['method']> = {
  0: 'GET',
  1: 'POST',
  2: 'PUT',
  3: 'DELETE',
  4: 'PATCH',
};

describe('Behavioural Endpoint x Role & Cross-Scope Security Execution (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;

  const sessions = new Map<
    RoleCode,
    { agent: ReturnType<typeof request.agent>; csrf: string }
  >();

  let student1Id: string;
  let student2Id: string;
  let pubExamId: string;
  let draftMathEs5AId: string;
  let section6AId: string;
  let inv2Number: string;
  let inv2Id: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();

    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    const rateKeys = [
      ...(await redis.getClient().keys('privacy:dsar-rate:*')),
      ...(await redis.getClient().keys('throttle:*')),
    ];
    if (rateKeys.length > 0) await redis.getClient().del(...rateKeys);

    const roleEmails: Record<RoleCode, { email: string; mfa: boolean }> = {
      SUPER_ADMIN: { email: 'superadmin@school.local', mfa: true },
      PRINCIPAL: { email: 'principal@school.local', mfa: true },
      ACADEMIC_COORDINATOR: { email: 'coordinator@school.local', mfa: false },
      TEACHER: { email: 'teacher@school.local', mfa: false },
      ACCOUNTANT: { email: 'accountant@school.local', mfa: true },
      ADMISSIONS: { email: 'admissions@school.local', mfa: false },
      LIBRARIAN: { email: 'librarian@school.local', mfa: false },
      CONTENT_EDITOR: { email: 'contenteditor@school.local', mfa: true },
      PARENT: { email: 'parent@school.local', mfa: false },
      STUDENT: { email: 'student@school.local', mfa: false },
    };

    for (const role of ALL_10_ROLES) {
      const info = roleEmails[role];
      const agent = request.agent(app.getHttpServer());
      const csrfRes = await agent.get('/api/v1/auth/csrf').expect(200);
      const csrf = csrfRes.body.csrfToken as string;

      const loginRes = await agent
        .post('/api/v1/auth/login')
        .set('X-CSRF-Token', csrf)
        .send({ email: info.email, password: 'DemoPass!2026' })
        .expect(200);

      if (info.mfa && loginRes.body.status === 'MFA_REQUIRED') {
        const code = generateSync({
          secret: DEMO_DEV_TOTP_SECRET,
          guardrails: createGuardrails({ MIN_SECRET_BYTES: 10 }),
        });
        await agent
          .post('/api/v1/auth/mfa/verify')
          .set('X-CSRF-Token', csrf)
          .send({ token: code })
          .expect(200);
      }

      sessions.set(role, { agent, csrf });
    }

    // Resolve seeded cross-scope targets using PRINCIPAL / ACCOUNTANT sessions
    const principalUser = await prisma.user.findUniqueOrThrow({
      where: { email: 'principal@school.local' },
    });
    const accountantUser = await prisma.user.findUniqueOrThrow({
      where: { email: 'accountant@school.local' },
    });

    await prisma.withRlsContext(
      { userId: principalUser.id, roleCodes: ['PRINCIPAL'] },
      async (tx) => {
        const s1 = await tx.student.findUniqueOrThrow({
          where: { admissionNumber: 'ADM-2026-001' },
        });
        const s2 = await tx.student.findUniqueOrThrow({
          where: { admissionNumber: 'ADM-2026-002' },
        });
        student1Id = s1.id;
        student2Id = s2.id;

        const sec6A = await tx.classSection.findFirstOrThrow({
          where: { gradeLevel: { code: 'GRADE_6' }, name: 'A' },
        });
        section6AId = sec6A.id;

        const pubExam = await tx.exam.findFirstOrThrow({
          where: { publishedAt: { not: null } },
          orderBy: { startDate: 'desc' },
        });
        pubExamId = pubExam.id;

        const draftEsMath = await tx.examSubject.findFirstOrThrow({
          where: {
            exam: { publishedAt: null },
            subject: { code: 'MATH' },
            classSection: { gradeLevel: { code: 'GRADE_5' } },
          },
        });
        draftMathEs5AId = draftEsMath.id;
      },
    );

    inv2Number = `INV-BEH-${Date.now()}`;
    await prisma.withRlsContext(
      { userId: accountantUser.id, roleCodes: ['ACCOUNTANT'] },
      async (tx) => {
        const fs = await tx.feeStructure.findFirstOrThrow();
        const inv2 = await tx.invoice.create({
          data: {
            invoiceNumber: inv2Number,
            studentId: student2Id,
            academicYearId: fs.academicYearId,
            feeStructureId: fs.id,
            dueDate: new Date('2026-12-31'),
            subtotal: 5000,
            discountAmount: 0,
            lateFeeAmount: 0,
            totalAmount: 5000,
            paidAmount: 0,
            status: 'ISSUED',
          },
        });
        inv2Id = inv2.id;
      },
    );
  });

  afterAll(async () => {
    const rateKeys = [
      ...(await redis.getClient().keys('privacy:dsar-rate:*')),
      ...(await redis.getClient().keys('throttle:*')),
    ];
    if (rateKeys.length > 0) await redis.getClient().del(...rateKeys);
    if (inv2Id) {
      const accountantUser = await prisma.user.findUnique({
        where: { email: 'accountant@school.local' },
      });
      if (accountantUser) {
        await prisma.withRlsContext(
          { userId: accountantUser.id, roleCodes: ['ACCOUNTANT'] },
          async (tx) => {
            await tx.invoice.deleteMany({ where: { id: inv2Id } });
          },
        );
      }
    }
    await app.close();
  });

  it('independently authored matrix matches 100% of live NestJS controller routes', () => {
    const discovered: string[] = [];
    for (const ctrl of ALL_CONTROLLERS) {
      const prefix = Reflect.getMetadata(PATH_METADATA, ctrl) as string;
      const proto = ctrl.prototype as unknown as Record<string, unknown>;
      for (const prop of Object.getOwnPropertyNames(proto)) {
        if (prop === 'constructor') continue;
        const handler = proto[prop];
        if (typeof handler !== 'function') continue;
        const routePath = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
        const methodEnum = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
        if (routePath === undefined || methodEnum === undefined) continue;
        const fullPath =
          '/api/v1/' + [prefix, routePath].filter((s) => s && s !== '/').join('/');
        discovered.push(`${METHOD_MAP[methodEnum]} ${fullPath.replace(/\/+/g, '/')}`);
      }
    }

    const declared = EXPECTED_ENDPOINT_BEHAVIOURS.map((e) => `${e.method} ${e.path}`);
    expect(new Set(declared).size).toBe(discovered.length);
    for (const route of discovered) {
      expect(declared, `Missing behavioural expectation for ${route}`).toContain(route);
    }
  });

  it('executes allowed and 403 denied behavioural checks for all 132 endpoints against real HTTP guards', async () => {
    const publicAgent = request.agent(app.getHttpServer());
    let publicCsrf = (await publicAgent.get('/api/v1/auth/csrf').expect(200)).body
      .csrfToken as string;

    const resolvePath = (template: string) =>
      template
        .replace(':id', DUMMY_UUID)
        .replace(':userId', DUMMY_UUID)
        .replace(':docId', DUMMY_UUID)
        .replace(':resultId', DUMMY_UUID)
        .replace(':receiptId', DUMMY_UUID)
        .replace(':studentId', DUMMY_UUID)
        .replace(':slug', 'sample-slug')
        .replace(':publicKey', 'sample-key')
        .replace(':variant', '640w.webp')
        .replace(':entityType', 'PAGE');

    const execCall = (
      agent: ReturnType<typeof request.agent>,
      csrf: string | undefined,
      spec: ExpectedEndpointBehaviour,
    ) => {
      const target = resolvePath(spec.path);
      const req = agent[spec.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete'](
        target,
      );
      if (csrf) req.set('X-CSRF-Token', csrf);
      if (spec.method !== 'GET') req.send({});
      return req;
    };

    for (const spec of EXPECTED_ENDPOINT_BEHAVIOURS) {
      if (spec.access === 'PUBLIC') {
        const useCsrf =
          spec.path !== '/api/v1/fees/webhooks/razorpay' &&
          spec.path !== '/api/v1/communications/webhooks/delivery'
            ? publicCsrf
            : undefined;
        const res = await execCall(publicAgent, useCsrf, spec);
        if (spec.path === '/api/v1/auth/csrf' && typeof res.body?.csrfToken === 'string') {
          publicCsrf = res.body.csrfToken;
        }
        if (
          spec.path === '/api/v1/auth/refresh' ||
          spec.path === '/api/v1/fees/webhooks/razorpay' ||
          spec.path === '/api/v1/communications/webhooks/delivery'
        ) {
          expect(res.status, `Public ${spec.method} ${spec.path} without valid token/HMAC`).toBe(401);
        } else {
          expect(
            [401, 403],
            `Public ${spec.method} ${spec.path} unexpectedly returned ${res.status}`,
          ).not.toContain(res.status);
        }
        continue;
      }

      if (spec.access === 'AUTHENTICATED') {
        // Unauthenticated must return 401 on protected routes (sending valid CSRF for mutating routes)
        const unauthRes = await execCall(publicAgent, publicCsrf, spec);
        expect(unauthRes.status, `Unauth ${spec.method} ${spec.path}`).toBe(401);

        if (!spec.skipSharedSessionMutation) {
          const teacherSess = sessions.get(ROLE_CODES.TEACHER)!;
          const okRes = await execCall(teacherSess.agent, teacherSess.csrf, spec);
          if (spec.path === '/api/v1/communications/notifications/:id/read') {
            // Unowned DUMMY_UUID notification triggers service-level recipient check, not PoliciesGuard
            expect([403, 404]).toContain(okRes.status);
          } else {
            expect([401, 403], `Auth ${spec.method} ${spec.path}`).not.toContain(okRes.status);
          }
        }
        continue;
      }

      const allowed = new Set(spec.allowedRoles ?? []);

      // 1. Unauthenticated access must fail with 401 (using publicAgent + valid CSRF so JwtAuthGuard executes)
      const unauth = await execCall(publicAgent, publicCsrf, spec);
      expect(unauth.status, `Unauth ${spec.method} ${spec.path}`).toBe(401);

      // 2. Test EVERY denied role across all 10 roles -> must return 403 FORBIDDEN
      for (const role of ALL_10_ROLES) {
        if (allowed.has(role)) continue;
        const sess = sessions.get(role)!;
        const res = await execCall(sess.agent, sess.csrf, spec);
        expect(
          res.status,
          `Expected 403 for denied role ${role} on ${spec.method} ${spec.path}, got ${res.status}`,
        ).toBe(403);
      }

      // 3. Test an allowed role -> PoliciesGuard allows (status != 401 && != 403)
      const sampleAllowedRole = spec.allowedRoles?.[0];
      expect(sampleAllowedRole).toBeDefined();
      const allowedSess = sessions.get(sampleAllowedRole!)!;
      const allowedRes = await execCall(allowedSess.agent, allowedSess.csrf, spec);
      expect(
        [401, 403],
        `Expected allowed role ${sampleAllowedRole} to pass PoliciesGuard on ${spec.method} ${spec.path}, got ${allowedRes.status}`,
      ).not.toContain(allowedRes.status);
    }
  }, 60000);

  it('executes cross-child, cross-class, cross-user, and break-glass negative behaviours', async () => {
    const parentSess = sessions.get(ROLE_CODES.PARENT)!;
    const studentSess = sessions.get(ROLE_CODES.STUDENT)!;
    const teacherSess = sessions.get(ROLE_CODES.TEACHER)!;

    // Cross-child: PARENT linked only to student1 (ADM-2026-001) cannot view student2 (ADM-2026-002)
    await parentSess.agent.get(`/api/v1/students/${student2Id}`).expect(404);
    await parentSess.agent.get(`/api/v1/students/${student2Id}/sensitive`).expect(404);
    await parentSess.agent
      .get(`/api/v1/exams/${pubExamId}/report-cards/${student2Id}/pdf`)
      .expect(404);
    await parentSess.agent
      .post('/api/v1/privacy/dsar')
      .set('X-CSRF-Token', parentSess.csrf)
      .send({ type: 'EXPORT', targetStudentId: student2Id, reason: 'cross-child attempt' })
      .expect(403);

    const parentInvoices = await parentSess.agent.get('/api/v1/fees/invoices').expect(200);
    const parentInvoiceNumbers = (parentInvoices.body as { invoiceNumber: string }[]).map(
      (i) => i.invoiceNumber,
    );
    expect(parentInvoiceNumbers).not.toContain(inv2Number);

    // Cross-user STUDENT: student1 cannot view student2 profile or report card PDF
    await studentSess.agent.get(`/api/v1/students/${student2Id}`).expect(404);
    await studentSess.agent
      .get(`/api/v1/exams/${pubExamId}/report-cards/${student2Id}/pdf`)
      .expect(404);
    const ownProfile = await studentSess.agent.get(`/api/v1/students/${student1Id}`).expect(200);
    expect(ownProfile.body.id).toBe(student1Id);

    // Cross-class / unassigned-subject TEACHER: teacher1 (5-A Science) denied on 6-A attendance, student2 profile, and 5-A Math marks
    await teacherSess.agent.get(`/api/v1/students/${student2Id}`).expect(404);
    await teacherSess.agent
      .post('/api/v1/attendance/bulk')
      .set('X-CSRF-Token', teacherSess.csrf)
      .send({
        classSectionId: section6AId,
        date: '2026-09-15',
        entries: [{ studentId: student2Id, status: 'PRESENT' }],
      })
      .expect(403);
    await teacherSess.agent
      .post('/api/v1/exams/results/bulk')
      .set('X-CSRF-Token', teacherSess.csrf)
      .send({
        examSubjectId: draftMathEs5AId,
        entries: [{ studentId: student1Id, marksObtained: 85, status: 'GRADED', isAbsent: false }],
      })
      .expect(403);

    // Super Admin break-glass negative & positive tests on public inbox
    const saSess = sessions.get(ROLE_CODES.SUPER_ADMIN)!;
    await saSess.agent.get('/api/v1/public-inbox/contact').expect(403);
    await saSess.agent.get('/api/v1/public-inbox/careers').expect(403);
    await saSess.agent
      .get('/api/v1/public-inbox/contact')
      .set('X-Break-Glass-Reason', 'Incident #INC-2026-09 triage audit')
      .expect(200);
    await saSess.agent
      .get('/api/v1/public-inbox/careers')
      .set('X-Break-Glass-Reason', 'Incident #INC-2026-09 careers review')
      .expect(200);
  });
});
