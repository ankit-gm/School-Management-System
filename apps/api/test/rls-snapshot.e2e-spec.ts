import { PrismaClient } from '@prisma/client';
import { ROLE_CODES } from '@sms/shared';
import { randomUUID } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/common/prisma/prisma.service';

interface SnapshotTable {
  relname: string;
  relrowsecurity: boolean;
  relforcerowsecurity: boolean;
}

interface SnapshotPolicy {
  tablename: string;
  policyname: string;
  permissive: string;
  roles: string[];
  cmd: string;
  qual: string | null;
  with_check: string | null;
}

interface RlsSnapshot {
  tables: SnapshotTable[];
  policies: SnapshotPolicy[];
}

describe('Database-Level PostgreSQL RLS Policy Snapshot (e2e)', () => {
  const appUrl =
    process.env['DATABASE_URL'] ??
    'postgresql://sms_app:dev_app_password@localhost:5432/sms_db?schema=public';
  const migratorUrl =
    process.env['DIRECT_MIGRATION_URL'] ??
    'postgresql://sms_migrator:dev_migrator_password@localhost:5432/sms_db?schema=public';

  let appPrisma: PrismaService;
  let migratorPrisma: PrismaClient;

  beforeAll(async () => {
    appPrisma = new PrismaService({ datasources: { db: { url: appUrl } } });
    migratorPrisma = new PrismaClient({ datasources: { db: { url: migratorUrl } } });
    await Promise.all([appPrisma.$connect(), migratorPrisma.$connect()]);
  });

  afterAll(async () => {
    await Promise.all([appPrisma.$disconnect(), migratorPrisma.$disconnect()]);
  });

  it('matches checked-in pg_class FORCE RLS flags and all pg_policies expressions exactly', async () => {
    const snapPath = existsSync(join(__dirname, 'rls-policies.snapshot.json'))
      ? join(__dirname, 'rls-policies.snapshot.json')
      : join(process.cwd(), 'test/rls-policies.snapshot.json');
    const expected = JSON.parse(readFileSync(snapPath, 'utf8')) as RlsSnapshot;

    const [roleRows, liveTables, livePolicies] = await Promise.all([
      appPrisma.$queryRaw<
        Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>
      >`SELECT current_user::text AS current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      migratorPrisma.$queryRaw<SnapshotTable[]>`
        SELECT c.relname::text AS relname, c.relrowsecurity, c.relforcerowsecurity
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        ORDER BY c.relname
      `,
      migratorPrisma.$queryRaw<SnapshotPolicy[]>`
        SELECT
          tablename::text AS tablename,
          policyname::text AS policyname,
          permissive::text AS permissive,
          ARRAY(SELECT r::text FROM unnest(roles) AS r) AS roles,
          cmd::text AS cmd,
          qual::text AS qual,
          with_check::text AS with_check
        FROM pg_catalog.pg_policies
        WHERE schemaname = 'public'
        ORDER BY tablename, policyname, cmd, permissive
      `,
    ]);

    expect(roleRows[0]).toEqual({
      current_user: 'sms_app',
      rolsuper: false,
      rolbypassrls: false,
    });

    // Every non-Prisma-migration table must enforce RLS + FORCE RLS
    const unprotected = liveTables.filter(
      (t) => t.relname !== '_prisma_migrations' && (!t.relrowsecurity || !t.relforcerowsecurity),
    );
    expect(unprotected).toEqual([]);

    // Snapshot comparison across every table and policy in pg_catalog.pg_policies
    expect(liveTables).toEqual(expected.tables);
    expect(livePolicies).toEqual(expected.policies);
  });

  it('fails closed under sms_app when session GUCs are unset across critical PII/ledger tables', async () => {
    const counts = await appPrisma.$transaction(async (tx) => {
      const [
        students,
        studentDocuments,
        staffProfiles,
        attendance,
        exams,
        reportCards,
        invoices,
        payments,
        notifications,
        bookLoans,
      ] = await Promise.all([
        tx.student.count(),
        tx.studentDocument.count(),
        tx.staffProfile.count(),
        tx.attendanceRecord.count(),
        tx.examResult.count(),
        tx.reportCard.count(),
        tx.invoice.count(),
        tx.payment.count(),
        tx.notification.count(),
        tx.bookLoan.count(),
      ]);
      return {
        students,
        studentDocuments,
        staffProfiles,
        attendance,
        exams,
        reportCards,
        invoices,
        payments,
        notifications,
        bookLoans,
      };
    });

    expect(counts).toEqual({
      students: 0,
      studentDocuments: 0,
      staffProfiles: 0,
      attendance: 0,
      exams: 0,
      reportCards: 0,
      invoices: 0,
      payments: 0,
      notifications: 0,
      bookLoans: 0,
    });
  });

  it('enforces strict role & relationship isolation on guardians and insert-only isolation on audit_logs (negative & positive DB tests)', async () => {
    const actorSystem = '00000000-0000-0000-0000-000000000000';
    const g6AId = randomUUID();
    const s6AId = randomUUID();
    const tag = randomUUID().slice(0, 8);

    // Seed a guardian + student enrolled ONLY in Grade 6-A (which seeded teacher@school.local does not teach)
    const [teacherUser, parentUser, sec6A] = await migratorPrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${actorSystem}, true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'PRINCIPAL,ADMISSIONS', true)`;
      const t = await tx.user.findUniqueOrThrow({ where: { email: 'teacher@school.local' }, select: { id: true } });
      const p = await tx.user.findUniqueOrThrow({ where: { email: 'parent@school.local' }, select: { id: true } });
      const cs = await tx.classSection.findFirstOrThrow({
        where: { gradeLevel: { code: 'GRADE_6' }, deletedAt: null },
        select: { id: true, academicYearId: true },
      });
      await tx.guardian.create({
        data: {
          id: g6AId,
          firstName: 'OtherClass',
          lastName: `Guardian-${tag}`,
          phone: `+919899${Math.floor(100000 + Math.random() * 899999)}`,
        },
      });
      await tx.student.create({
        data: {
          id: s6AId,
          admissionNumber: `RLS-G6-${tag}`,
          firstName: 'Grade6',
          lastName: 'Student',
          dob: new Date('2015-05-05T00:00:00Z'),
          gender: 'FEMALE',
        },
      });
      await tx.studentGuardian.create({
        data: { studentId: s6AId, guardianId: g6AId, relationship: 'MOTHER', isPrimary: true },
      });
      await tx.studentEnrollment.create({
        data: {
          studentId: s6AId,
          academicYearId: cs.academicYearId,
          classSectionId: cs.id,
          status: 'ACTIVE',
        },
      });
      return [t, p, cs] as const;
    });

    try {
      expect(sec6A.id).toBeTruthy();

      // 1. guardians: Teacher can read own Grade 5-A guardian, NEVER Grade 6-A guardian (0 rows)
      const teacherGuardians = await appPrisma.withRlsContext(
        { userId: teacherUser.id, roleCodes: [ROLE_CODES.TEACHER] },
        async (tx) => {
          const allVisible = await tx.guardian.findMany({ select: { id: true } });
          const forbiddenVisible = await tx.guardian.findMany({ where: { id: g6AId }, select: { id: true } });
          const linkForbidden = await tx.studentGuardian.findMany({ where: { guardianId: g6AId }, select: { id: true } });
          return { allVisible, forbiddenVisible, linkForbidden };
        },
      );
      expect(teacherGuardians.allVisible.length).toBeGreaterThan(0);
      expect(teacherGuardians.forbiddenVisible).toEqual([]);
      expect(teacherGuardians.linkForbidden).toEqual([]);

      // 2. guardians: Parent reads ONLY own guardian record; STUDENT, LIBRARIAN, and unset context read 0 rows
      const parentGuardians = await appPrisma.withRlsContext(
        { userId: parentUser.id, roleCodes: [ROLE_CODES.PARENT] },
        (tx) => tx.guardian.findMany({ select: { id: true, userId: true } }),
      );
      expect(parentGuardians).toHaveLength(1);
      expect(parentGuardians[0]!.userId).toBe(parentUser.id);

      for (const deniedRole of [ROLE_CODES.STUDENT, ROLE_CODES.LIBRARIAN]) {
        const rows = await appPrisma.withRlsContext(
          { userId: actorSystem, roleCodes: [deniedRole] },
          (tx) => tx.guardian.findMany({ select: { id: true } }),
        );
        expect(rows).toEqual([]);
      }
      const unsetGuardians = await appPrisma.guardian.findMany({ select: { id: true } });
      expect(unsetGuardians).toEqual([]);

      // 3. audit_logs: SYSTEM_AUDIT can INSERT (plain INSERT without RETURNING), but CANNOT SELECT/UPDATE/DELETE
      const probeLogId = randomUUID();
      await appPrisma.withRlsContext(
        { userId: actorSystem, roleCodes: ['SYSTEM_AUDIT'] },
        (tx) => tx.$executeRaw`
          INSERT INTO "audit_logs" ("id", "action", "resource", "status", "createdAt")
          VALUES (${probeLogId}, 'RLS_SNAPSHOT_PROBE', 'audit_logs', 'SUCCESS'::"AuditStatus", NOW())
        `,
      );

      const sysAuditReadCount = await appPrisma.withRlsContext(
        { userId: actorSystem, roleCodes: ['SYSTEM_AUDIT'] },
        (tx) => tx.auditLog.count({ where: { id: probeLogId } }),
      );
      expect(sysAuditReadCount).toBe(0);

      // Permitted roles (SUPER_ADMIN, PRINCIPAL, SYSTEM_PRIVACY) can SELECT audit_logs
      for (const allowedRole of [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL, 'SYSTEM_PRIVACY']) {
        const found = await appPrisma.withRlsContext(
          { userId: actorSystem, roleCodes: [allowedRole] },
          (tx) => tx.auditLog.findUnique({ where: { id: probeLogId }, select: { id: true } }),
        );
        expect(found?.id).toBe(probeLogId);
      }

      // Non-permitted app roles and unset context CANNOT read audit_logs (0 rows) and CANNOT insert directly
      for (const deniedAuditRole of [
        ROLE_CODES.ACADEMIC_COORDINATOR,
        ROLE_CODES.TEACHER,
        ROLE_CODES.ACCOUNTANT,
        ROLE_CODES.ADMISSIONS,
        ROLE_CODES.LIBRARIAN,
        ROLE_CODES.PARENT,
        ROLE_CODES.STUDENT,
      ]) {
        const cnt = await appPrisma.withRlsContext(
          { userId: actorSystem, roleCodes: [deniedAuditRole] },
          (tx) => tx.auditLog.count(),
        );
        expect(cnt).toBe(0);

        await expect(
          appPrisma.withRlsContext({ userId: actorSystem, roleCodes: [deniedAuditRole] }, (tx) =>
            tx.auditLog.create({
              data: { action: 'FORBIDDEN_INSERT', resource: 'audit_logs', status: 'DENIED' },
            }),
          ),
        ).rejects.toThrow(/row-level security|permission denied/i);
      }

      // Even PRINCIPAL cannot bypass AuditService to INSERT/UPDATE/DELETE audit_logs directly
      await expect(
        appPrisma.withRlsContext({ userId: actorSystem, roleCodes: [ROLE_CODES.PRINCIPAL] }, (tx) =>
          tx.auditLog.create({
            data: { action: 'BYPASS_INSERT', resource: 'audit_logs', status: 'DENIED' },
          }),
        ),
      ).rejects.toThrow(/row-level security/i);
      await expect(
        appPrisma.withRlsContext({ userId: actorSystem, roleCodes: [ROLE_CODES.PRINCIPAL] }, (tx) =>
          tx.auditLog.updateMany({ where: { id: probeLogId }, data: { action: 'TAMPER' } }),
        ),
      ).rejects.toThrow(/permission denied|row-level security/i);
      await expect(
        appPrisma.withRlsContext({ userId: actorSystem, roleCodes: [ROLE_CODES.PRINCIPAL] }, (tx) =>
          tx.auditLog.deleteMany({ where: { id: probeLogId } }),
        ),
      ).rejects.toThrow(/permission denied|row-level security/i);

      expect(await appPrisma.auditLog.count()).toBe(0);
    } finally {
      await migratorPrisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.user_id', ${actorSystem}, true)`;
        await tx.$executeRaw`SELECT set_config('app.role_codes', 'PRINCIPAL,ADMISSIONS', true)`;
        await tx.studentEnrollment.deleteMany({ where: { studentId: s6AId } });
        await tx.studentGuardian.deleteMany({ where: { studentId: s6AId } });
        await tx.student.deleteMany({ where: { id: s6AId } });
        await tx.guardian.deleteMany({ where: { id: g6AId } });
        await tx.$executeRaw`DELETE FROM audit_logs WHERE action = 'RLS_SNAPSHOT_PROBE'`;
      });
    }
  });
});
