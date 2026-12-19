import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DEFAULT_ROLE_DEFINITIONS } from '@sms/shared';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALLOW_MFA_PENDING_KEY,
  ALLOW_MFA_SETUP_KEY,
  IS_PUBLIC_KEY,
  POLICIES_KEY,
  SKIP_CSRF_KEY,
  SKIP_POLICY_KEY,
  type RequiredPolicy,
} from '../../common/decorators/auth.decorators';
import { AcademicsController } from '../academics/academics.controller';
import { AdmissionsController } from '../admissions/admissions.controller';
import { AttendanceController } from '../attendance/attendance.controller';
import { AuditController } from '../audit/audit.controller';
import { AuthController } from '../auth/auth.controller';
import { CommunicationsController } from '../communications/communications.controller';
import { ContentController } from '../content/content.controller';
import { ExamsController } from '../exams/exams.controller';
import { FeesController } from '../fees/fees.controller';
import { HealthController } from '../health/health.controller';
import { LibraryController } from '../library/library.controller';
import { PrivacyController } from '../privacy/privacy.controller';
import { PublicContentController } from '../public-content/public-content.controller';
import { PublicInboxController } from '../public-inbox/public-inbox.controller';
import { ReportsController } from '../reports/reports.controller';
import { RolesController } from './roles.controller';
import { SettingsController } from '../settings/settings.controller';
import { StaffController } from '../staff/staff.controller';
import { StudentsController } from '../students/students.controller';

const CONTROLLERS = [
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
] as const;

const E2E_SUITE_BY_CONTROLLER: Record<string, string> = {
  AuthController: 'vertical-slice.e2e-spec.ts',
  HealthController: 'vertical-slice.e2e-spec.ts',
  SettingsController: 'fees.e2e-spec.ts',
  RolesController: 'vertical-slice.e2e-spec.ts',
  AuditController: 'exams.e2e-spec.ts',
  StaffController: 'academics-staff.e2e-spec.ts',
  AcademicsController: 'academics-staff.e2e-spec.ts',
  AdmissionsController: 'admissions-communications.e2e-spec.ts',
  StudentsController: 'vertical-slice.e2e-spec.ts',
  AttendanceController: 'vertical-slice.e2e-spec.ts',
  ExamsController: 'exams.e2e-spec.ts',
  FeesController: 'fees.e2e-spec.ts',
  CommunicationsController: 'admissions-communications.e2e-spec.ts',
  LibraryController: 'privacy-library.e2e-spec.ts',
  PrivacyController: 'privacy-library.e2e-spec.ts',
  ReportsController: 'reports.e2e-spec.ts',
  PublicContentController: 'public-website.e2e-spec.ts',
  PublicInboxController: 'public-website.e2e-spec.ts',
  ContentController: 'public-website.e2e-spec.ts',
};

const EXPECTED_PUBLIC_ROUTES = new Set<string>([
  'GET /api/v1/auth/csrf',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/refresh',
  'POST /api/v1/auth/accept-invite',
  'GET /api/v1/health/live',
  'GET /api/v1/health/ready',
  'GET /api/v1/health/metrics',
  'GET /api/v1/admissions/public/captcha',
  'POST /api/v1/admissions/public/otp/request',
  'POST /api/v1/admissions/public/otp/verify',
  'POST /api/v1/admissions/public/enquiry',
  'POST /api/v1/admissions/public/status',
  'POST /api/v1/fees/webhooks/razorpay',
  'POST /api/v1/communications/webhooks/delivery',
  'GET /api/v1/public-content/site-settings',
  'GET /api/v1/public-content/pages/:slug',
  'GET /api/v1/public-content/news',
  'GET /api/v1/public-content/news/:slug',
  'GET /api/v1/public-content/events',
  'GET /api/v1/public-content/notices',
  'GET /api/v1/public-content/gallery/albums',
  'GET /api/v1/public-content/gallery/albums/:slug',
  'GET /api/v1/public-content/downloads',
  'GET /api/v1/public-content/downloads/:slug/file',
  'GET /api/v1/public-content/staff-directory',
  'GET /api/v1/public-content/testimonials',
  'GET /api/v1/public-content/careers',
  'GET /api/v1/public-content/search',
  'GET /api/v1/public-content/media/:publicKey/:variant',
  'POST /api/v1/public-inbox/contact',
  'POST /api/v1/public-inbox/careers/apply',
]);

const EXPECTED_SKIP_POLICY_AUTH_ROUTES = new Set<string>([
  'POST /api/v1/auth/mfa/setup',
  'POST /api/v1/auth/mfa/enable',
  'POST /api/v1/auth/mfa/verify',
  'POST /api/v1/auth/logout',
  'GET /api/v1/auth/me',
  'GET /api/v1/communications/notifications',
  'PATCH /api/v1/communications/notifications/:id/read',
  'GET /api/v1/communications/preferences',
  'PATCH /api/v1/communications/preferences',
]);

const EXPECTED_SKIP_CSRF_ROUTES = new Set<string>([
  'POST /api/v1/fees/webhooks/razorpay',
  'POST /api/v1/communications/webhooks/delivery',
  'POST /api/v1/auth/accept-invite',
  'POST /api/v1/auth/refresh',
  'POST /api/v1/admissions/public/otp/request',
  'POST /api/v1/admissions/public/otp/verify',
  'POST /api/v1/admissions/public/enquiry',
  'POST /api/v1/admissions/public/status',
  'POST /api/v1/public-inbox/contact',
  'POST /api/v1/public-inbox/careers/apply',
]);

interface RouteRow {
  method: string;
  fullPath: string;
  controller: string;
  handler: string;
  authMode: string;
  csrfMode: string;
  policies: RequiredPolicy[];
  allowedRoleScopes: string;
  e2eSuite: string;
}

function normalizePath(prefix: string, suffix: string): string {
  const parts = ['/api/v1', prefix, suffix]
    .map((p) => p.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean);
  return `/${parts.join('/')}`;
}

function getMeta<T>(key: string | symbol, target: object, fallback?: T): T | undefined {
  return (Reflect.getMetadata(key, target) as T | undefined) ?? fallback;
}

function collectRouteRows(): RouteRow[] {
  const rows: RouteRow[] = [];
  for (const ctrl of CONTROLLERS) {
    const ctrlPath = getMeta<string>(PATH_METADATA, ctrl, '') ?? '';
    const ctrlPublic = Boolean(getMeta<boolean>(IS_PUBLIC_KEY, ctrl, false));
    const ctrlSkipPolicy = Boolean(getMeta<boolean>(SKIP_POLICY_KEY, ctrl, false));
    const ctrlSkipCsrf = Boolean(getMeta<boolean>(SKIP_CSRF_KEY, ctrl, false));
    const ctrlPolicies = getMeta<RequiredPolicy[]>(POLICIES_KEY, ctrl) ?? [];

    for (const prop of Object.getOwnPropertyNames(ctrl.prototype)) {
      if (prop === 'constructor') continue;
      const handler = (ctrl.prototype as unknown as Record<string, unknown>)[prop] as object;
      const methodNum = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      const methodPath = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
      if (methodNum === undefined || methodPath === undefined) continue;

      const method = RequestMethod[methodNum] ?? String(methodNum);
      const fullPath = normalizePath(ctrlPath, methodPath);
      const isPublic = Boolean(getMeta<boolean>(IS_PUBLIC_KEY, handler, ctrlPublic));
      const skipPolicy = Boolean(getMeta<boolean>(SKIP_POLICY_KEY, handler, ctrlSkipPolicy));
      const skipCsrf = Boolean(getMeta<boolean>(SKIP_CSRF_KEY, handler, ctrlSkipCsrf));
      const allowMfaSetup = Boolean(getMeta<boolean>(ALLOW_MFA_SETUP_KEY, handler, false));
      const allowMfaPending = Boolean(getMeta<boolean>(ALLOW_MFA_PENDING_KEY, handler, false));
      const policies = getMeta<RequiredPolicy[]>(POLICIES_KEY, handler) ?? ctrlPolicies;

      const authMode = isPublic
        ? '@Public'
        : allowMfaSetup
          ? 'JWT (`mfa_setup`)'
          : allowMfaPending
            ? 'JWT (`mfa_pending`)'
            : skipPolicy
              ? 'JWT (`@SkipPolicyCheck`)'
              : 'JWT + PoliciesGuard';

      const isSafe = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
      const csrfMode = isSafe ? 'Safe (GET)' : skipCsrf ? '@SkipCsrf' : 'Origin + Double-Submit CSRF';

      const roleScopes = isPublic
        ? 'Public (CAPTCHA / HMAC / Cookie)'
        : skipPolicy && policies.length === 0
          ? 'Any Authenticated User (OWN/Self-Service)'
          : DEFAULT_ROLE_DEFINITIONS.flatMap((role) => {
              const matchedAll = policies.every((pol) =>
                role.grants.some((g) => g.resource === pol.resource && g.action === pol.action),
              );
              if (!matchedAll) return [];
              const scopes = Array.from(
                new Set(
                  policies.flatMap((pol) =>
                    role.grants
                      .filter((g) => g.resource === pol.resource && g.action === pol.action)
                      .map((g) => g.scope),
                  ),
                ),
              );
              return [`\`${role.code}\` (${scopes.join('/')})`];
            }).join(', ') || 'Explicit Grant / Break-Glass Only';

      rows.push({
        method,
        fullPath,
        controller: ctrl.name,
        handler: prop,
        authMode,
        csrfMode,
        policies,
        allowedRoleScopes: roleScopes,
        e2eSuite: E2E_SUITE_BY_CONTROLLER[ctrl.name] ?? '—',
      });
    }
  }
  return rows;
}

function renderMarkdown(rows: RouteRow[]): string {
  const header = [
    '# Generated Endpoint Role & Scope Test Matrix',
    '',
    '> **Auto-generated from NestJS controller decorator metadata (`@Public`, `@CheckPolicies`, `@SkipPolicyCheck`, `@SkipCsrf`) cross-referenced against `DEFAULT_ROLE_DEFINITIONS` in [endpoint-matrix.spec.ts](../apps/api/src/modules/roles/endpoint-matrix.spec.ts).**',
    '> Do not hand-edit this file. Run `GENERATE_ENDPOINT_MATRIX=1 pnpm --filter @sms/api test` to regenerate.',
    '',
    `Total verified controller endpoints: **${rows.length}**`,
    '',
    '| # | Method | Path | Handler | Auth / Guard | CSRF | Required `@CheckPolicies` | Permitted Role Scopes (`DEFAULT_ROLE_DEFINITIONS`) | Test Suite |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  const body = rows.map((r, idx) => {
    const polStr =
      r.policies.length > 0
        ? r.policies.map((p) => `\`${p.resource}:${p.action}\``).join(' + ')
        : '—';
    return `| ${idx + 1} | \`${r.method}\` | \`${r.fullPath}\` | \`${r.controller}.${r.handler}\` | ${r.authMode} | ${r.csrfMode} | ${polStr} | ${r.allowedRoleScopes} | \`${r.e2eSuite}\` |`;
  });

  return `${[...header, ...body].join('\n')}\n`;
}

describe('Endpoint Role/Scope Security Matrix', () => {
  const rows = collectRouteRows();

  it('covers all 16 controllers and ensures every endpoint fails closed unless explicitly allowlisted', () => {
    expect(rows.length).toBeGreaterThanOrEqual(70);

    for (const row of rows) {
      const signature = `${row.method} ${row.fullPath}`;
      if (row.authMode === '@Public') {
        expect(EXPECTED_PUBLIC_ROUTES.has(signature)).toBe(true);
        continue;
      }

      if (row.policies.length === 0) {
        expect(EXPECTED_SKIP_POLICY_AUTH_ROUTES.has(signature)).toBe(true);
      } else {
        for (const policy of row.policies) {
          const someRoleHasGrant = DEFAULT_ROLE_DEFINITIONS.some((role) =>
            role.grants.some((g) => g.resource === policy.resource && g.action === policy.action),
          );
          expect(someRoleHasGrant).toBe(true);
        }
      }

      const isSafe = row.method === 'GET' || row.method === 'HEAD' || row.method === 'OPTIONS';
      if (!isSafe && row.csrfMode === '@SkipCsrf') {
        expect(EXPECTED_SKIP_CSRF_ROUTES.has(signature)).toBe(true);
      }
    }
  });

  it('matches the generated docs/ENDPOINT_ROLE_SCOPE_MATRIX.md table exactly', () => {
    const docPath = path.resolve(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      '..',
      'docs',
      'ENDPOINT_ROLE_SCOPE_MATRIX.md',
    );
    const rendered = renderMarkdown(rows);

    if (process.env['GENERATE_ENDPOINT_MATRIX'] === '1') {
      fs.writeFileSync(docPath, rendered, 'utf8');
    }

    expect(fs.existsSync(docPath)).toBe(true);
    const actual = fs.readFileSync(docPath, 'utf8');
    expect(actual).toBe(rendered);
  });
});
