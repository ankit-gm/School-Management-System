import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const API_SRC = path.resolve(__dirname, '..', '..');
const WEB_SRC = path.resolve(__dirname, '..', '..', '..', '..', 'web', 'src');
const SHARED_SRC = path.resolve(__dirname, '..', '..', '..', '..', '..', 'packages', 'shared', 'src');

function collectTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      if (!entry.name.endsWith('.spec.ts') && !entry.name.endsWith('.test.ts')) {
        results.push(full);
      }
    }
  }
  return results;
}

describe('System Context & GUC Static Security Guardrail', () => {
  const SYSTEM_CONTEXT_ROLES = [
    'SYSTEM_WEBHOOK',
    'SYSTEM_PRIVACY',
    'SYSTEM_RETENTION',
    'SYSTEM_NOTIF_WORKER',
    'SYSTEM_AUDIT',
    'PUBLIC_ADMISSIONS_INTAKE',
    'PUBLIC_STATUS_LOOKUP',
    'PUBLIC_CONTENT',
    'PUBLIC_INBOX_INTAKE',
    'SYSTEM_CONTENT_SCHEDULER',
    'SYSTEM_CONTENT_PII_SCAN',
  ];

  const ALLOWED_SYSTEM_CONTEXT_FILES = new Set([
    path.join(API_SRC, 'modules', 'fees', 'fees.repository.ts'),
    path.join(API_SRC, 'modules', 'privacy', 'privacy.repository.ts'),
    path.join(API_SRC, 'modules', 'communications', 'communications.repository.ts'),
    path.join(API_SRC, 'modules', 'admissions', 'admissions.repository.ts'),
    path.join(API_SRC, 'modules', 'audit', 'audit.service.ts'),
    path.join(API_SRC, 'modules', 'public-content', 'public-content.repository.ts'),
    path.join(API_SRC, 'modules', 'public-inbox', 'public-inbox.repository.ts'),
    path.join(API_SRC, 'modules', 'content', 'content.repository.ts'),
    path.join(API_SRC, 'common', 'prisma', 'public-prisma.service.ts'),
  ]);

  it('proves set_config("app.role_codes") and set_config("app.user_id") are confined strictly to PrismaService and JwtAuthGuard (verified DB roles)', () => {
    const allApiFiles = collectTsFiles(API_SRC);
    const allowedGucFiles = new Set([
      path.join(API_SRC, 'common', 'prisma', 'prisma.service.ts'),
      path.join(API_SRC, 'common', 'guards', 'jwt-auth.guard.ts'),
    ]);

    for (const file of allApiFiles) {
      const content = fs.readFileSync(file, 'utf8');
      if (content.includes('app.role_codes') || content.includes('app.user_id')) {
        expect(allowedGucFiles.has(file)).toBe(true);
      }
    }
  });

  it('proves system/public context role identifiers only exist inside allowlisted repository classes (never controllers, guards, schemas, or web)', () => {
    const files = [...collectTsFiles(API_SRC), ...collectTsFiles(WEB_SRC), ...collectTsFiles(SHARED_SRC)];

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const sysRole of SYSTEM_CONTEXT_ROLES) {
        if (new RegExp(`\\b${sysRole}\\b`).test(content)) {
          expect(ALLOWED_SYSTEM_CONTEXT_FILES.has(file), `Unexpected ${sysRole} in ${file}`).toBe(true);
        }
      }
    }
  });

  it('proves JwtAuthGuard derives app.role_codes exclusively from database activeRoles and zero controllers/guards accept client role headers', () => {
    const jwtGuardContent = fs.readFileSync(
      path.join(API_SRC, 'common', 'guards', 'jwt-auth.guard.ts'),
      'utf8',
    );
    expect(jwtGuardContent).toContain("set_config('app.role_codes', ${roleCodes.join(',')}, true)");
    expect(jwtGuardContent).toContain('const roleCodes = activeRoles.map((r) => r.code)');

    const securityAndControllers = [
      ...collectTsFiles(path.join(API_SRC, 'common', 'guards')),
      ...collectTsFiles(path.join(API_SRC, 'modules')),
    ].filter((f) => f.endsWith('.controller.ts') || f.endsWith('.guard.ts'));

    for (const file of securityAndControllers) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/x-role-codes|req\.headers\[['"]x-role|req\.body\..*roleCodes/i);
    }
  });

  it('explicitly audits bulk-import CLI RLS context, active PRINCIPAL/SUPER_ADMIN operator verification, CSV SHA-256 provenance, and 0o600 artifact security', () => {
    const bulkImportPath = path.resolve(API_SRC, '..', 'prisma', 'bulk-import.ts');
    expect(fs.existsSync(bulkImportPath)).toBe(true);
    const content = fs.readFileSync(bulkImportPath, 'utf8');

    // Only SYSTEM_AUTH (operator lookup) and SYSTEM_AUDIT (audit_logs append) system contexts are allowed
    for (const sysRole of SYSTEM_CONTEXT_ROLES) {
      if (new RegExp(`\\b${sysRole}\\b`).test(content)) {
        expect(['SYSTEM_AUTH', 'SYSTEM_AUDIT']).toContain(sysRole);
      }
    }

    // Operator authentication (password + single-use TOTP MFA, non-echoing prompt only) & RLS binding
    expect(content).toContain("actorRoles.includes('PRINCIPAL')");
    expect(content).toContain("actorRoles.includes('SUPER_ADMIN')");
    expect(content).toContain('argon2.verify');
    expect(content).toContain('totpSecretEncrypted');
    expect(content).toContain('verifySync');
    expect(content).toContain('PILOT_BULK_IMPORT_TOTP_CONSUMED');
    expect(content).toContain('promptHiddenCredential');
    expect(content).toContain("set_config('app.user_id', ${actor.id}, true)");
    expect(content).toContain("set_config('app.role_codes', ${actorRoleCodesCsv}, true)");
    expect(content).toContain('sourceCsvSha256');
    expect(content).toContain('mode: 0o600');
    expect(content).not.toContain('shredSourceCsvFile');
    expect(content).not.toContain('--shred-source');
    // Audit log inserts must attribute operator UUID (${actor.id} / ${verifiedActor.id}), never hardcoded nil UUID
    const auditInsertMatches = content.match(/INSERT INTO "audit_logs"[\s\S]*?\)\s*VALUES\s*\([\s\S]*?\);/g) ?? [];
    expect(auditInsertMatches.length).toBe(3);
    for (const stmt of auditInsertMatches) {
      expect(stmt).not.toContain('00000000-0000-0000-0000-000000000000');
      expect(stmt).toMatch(/\$\{(?:actor\.id|verifiedActor\.id)\}/);
    }
  });

  it('proves PublicPrismaService is isolated to public modules and refuses non-public role contexts', () => {
    const allowedImporters = new Set([
      path.join(API_SRC, 'common', 'common.module.ts'),
      path.join(API_SRC, 'common', 'prisma', 'public-prisma.service.ts'),
      path.join(API_SRC, 'modules', 'public-content', 'public-content.repository.ts'),
      path.join(API_SRC, 'modules', 'public-inbox', 'public-inbox.repository.ts'),
    ]);

    for (const file of collectTsFiles(API_SRC)) {
      const content = fs.readFileSync(file, 'utf8');
      if (/\bPublicPrismaService\b/.test(content)) {
        expect(
          allowedImporters.has(file),
          `PublicPrismaService must not be imported/referenced in ${file}`,
        ).toBe(true);
      }
    }

    const publicPrismaContent = fs.readFileSync(
      path.join(API_SRC, 'common', 'prisma', 'public-prisma.service.ts'),
      'utf8',
    );
    expect(publicPrismaContent).toContain("ALLOWED_PUBLIC_POOL_ROLES = new Set(['PUBLIC_CONTENT', 'PUBLIC_INBOX_INTAKE'])");
    expect(publicPrismaContent).toContain("config.get('PUBLIC_DATABASE_URL'");
  });
});
