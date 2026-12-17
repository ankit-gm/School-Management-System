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

interface SnapshotFunction {
  proname: string;
  args: string;
  prosecdef: boolean;
  owner: string;
  owner_bypassrls: boolean;
  proacl: string[];
  proconfig: string[];
}

interface RlsSnapshot {
  tables: SnapshotTable[];
  policies: SnapshotPolicy[];
  functions: SnapshotFunction[];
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

    const [roleRows, liveTables, livePolicies, liveFunctions] = await Promise.all([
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
      migratorPrisma.$queryRaw<SnapshotFunction[]>`
        SELECT
          p.proname::text AS proname,
          pg_get_function_identity_arguments(p.oid)::text AS args,
          p.prosecdef AS prosecdef,
          r.rolname::text AS owner,
          r.rolbypassrls AS owner_bypassrls,
          ARRAY(SELECT a::text FROM unnest(p.proacl) AS a ORDER BY a) AS proacl,
          COALESCE(p.proconfig, ARRAY[]::text[]) AS proconfig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
        WHERE n.nspname = 'public'
        ORDER BY p.proname, args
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

    // Every SECURITY DEFINER helper must:
    //  1. take zero arguments (identity strictly from session GUCs),
    //  2. be owned by a role WITHOUT BYPASSRLS,
    //  3. revoke EXECUTE from PUBLIC and grant only to sms_app (plus owner),
    //  4. pin search_path = public, pg_temp.
    const secDefFunctions = liveFunctions.filter((fn) => fn.prosecdef);
    expect(secDefFunctions.length).toBeGreaterThan(0);
    for (const fn of secDefFunctions) {
      expect(fn.args).toBe('');
      expect(fn.owner_bypassrls).toBe(false);
      expect(fn.proacl.some((acl) => acl.startsWith('='))).toBe(false);
      expect(fn.proacl.some((acl) => acl.startsWith('sms_app='))).toBe(true);
      expect(fn.proconfig).toContain('search_path=public, pg_temp');
    }

    // Snapshot comparison across every table, policy, and function in pg_catalog
    expect(liveTables).toEqual(expected.tables);
    expect(livePolicies).toEqual(expected.policies);
    expect(liveFunctions).toEqual(expected.functions);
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

  it('prevents cross-user leakage across SECURITY DEFINER helpers and scoped tables when switching users', async () => {
    const actorSystem = '00000000-0000-0000-0000-000000000000';
    const tag = randomUUID().slice(0, 8);
    const parentBUserId = randomUUID();
    const guardianBId = randomUUID();
    const studentBId = randomUUID();
    const invoiceBId = randomUUID();
    const teacher2UserId = randomUUID();
    const teacher2StaffId = randomUUID();

    const setup = await migratorPrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${actorSystem}, true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'PRINCIPAL,ADMISSIONS,ACCOUNTANT,ACADEMIC_COORDINATOR,SYSTEM_AUTH', true)`;

      const parentAUser = await tx.user.findUniqueOrThrow({
        where: { email: 'parent@school.local' },
        select: { id: true },
      });
      const parentAGuardian = await tx.guardian.findFirstOrThrow({
        where: { userId: parentAUser.id },
        select: { id: true },
      });
      const studentA = await tx.student.findFirstOrThrow({
        where: { guardians: { some: { guardianId: parentAGuardian.id } } },
        select: { id: true, userId: true },
      });
      const teacher1User = await tx.user.findUniqueOrThrow({
        where: { email: 'teacher@school.local' },
        select: { id: true },
      });
      const sec6A = await tx.classSection.findFirstOrThrow({
        where: { gradeLevel: { code: 'GRADE_6' }, deletedAt: null },
        select: { id: true, academicYearId: true },
      });
      const feeStructureAny = await tx.feeStructure.findFirstOrThrow({ select: { id: true } });
      const subjectIso = await tx.subject.create({
        data: { code: `ISO-${tag}`, name: `Isolation Subject ${tag}` },
        select: { id: true },
      });

      // Parent B + Guardian B + Student B in Grade 6-A + Invoice B
      await tx.user.create({
        data: {
          id: parentBUserId,
          email: `parent-b-${tag}@school.local`,
          passwordHash: 'not-used',
          firstName: 'ParentB',
          lastName: `Iso-${tag}`,
        },
      });
      await tx.guardian.create({
        data: {
          id: guardianBId,
          userId: parentBUserId,
          firstName: 'ParentB',
          lastName: `Iso-${tag}`,
          phone: `+919800${Math.floor(100000 + Math.random() * 899999)}`,
        },
      });
      await tx.student.create({
        data: {
          id: studentBId,
          admissionNumber: `ISO-B-${tag}`,
          firstName: 'StudentB',
          lastName: 'Isolated',
          dob: new Date('2015-03-03T00:00:00Z'),
          gender: 'MALE',
        },
      });
      await tx.studentGuardian.create({
        data: { studentId: studentBId, guardianId: guardianBId, relationship: 'FATHER', isPrimary: true },
      });
      await tx.studentEnrollment.create({
        data: {
          studentId: studentBId,
          academicYearId: sec6A.academicYearId,
          classSectionId: sec6A.id,
          status: 'ACTIVE',
        },
      });
      await tx.invoice.create({
        data: {
          id: invoiceBId,
          invoiceNumber: `INV-ISO-${tag}`,
          studentId: studentBId,
          academicYearId: sec6A.academicYearId,
          feeStructureId: feeStructureAny.id,
          dueDate: new Date('2026-12-31T00:00:00Z'),
          subtotal: '500.00',
          totalAmount: '500.00',
          status: 'ISSUED',
        },
      });

      // Teacher 2 assigned ONLY to Grade 6-A
      await tx.user.create({
        data: {
          id: teacher2UserId,
          email: `teacher-2-${tag}@school.local`,
          passwordHash: 'not-used',
          firstName: 'Teacher2',
          lastName: 'Grade6',
        },
      });
      await tx.staffProfile.create({
        data: {
          id: teacher2StaffId,
          userId: teacher2UserId,
          employeeCode: `EMP-ISO-${tag}`,
          designation: 'Teacher',
          joiningDate: new Date('2024-04-01T00:00:00Z'),
        },
      });
      await tx.classSubjectTeacher.create({
        data: {
          staffProfileId: teacher2StaffId,
          classSectionId: sec6A.id,
          subjectId: subjectIso.id,
        },
      });

      return {
        parentAUserId: parentAUser.id,
        parentAGuardianId: parentAGuardian.id,
        studentA,
        teacher1UserId: teacher1User.id,
        subjectIsoId: subjectIso.id,
      };
    });

    type HelperIds = {
      guardians: string[];
      guardianStudents: string[];
      accessibleStudents: string[];
      teacherStudents: string[];
      teacherGuardians: string[];
      invoices: string[];
      payments: string[];
    };

    const readHelpers = async (userId: string, roleCodes: string[]): Promise<HelperIds> =>
      appPrisma.withRlsContext({ userId, roleCodes }, async (tx) => {
        const rows = await tx.$queryRaw<Array<{
          guardians: string[] | null;
          guardian_students: string[] | null;
          accessible_students: string[] | null;
          teacher_students: string[] | null;
          teacher_guardians: string[] | null;
          invoices: string[] | null;
          payments: string[] | null;
        }>>`
          SELECT
            public.sms_my_guardian_ids() AS guardians,
            public.sms_my_guardian_student_ids() AS guardian_students,
            public.sms_my_accessible_student_ids() AS accessible_students,
            public.sms_my_teacher_student_ids() AS teacher_students,
            public.sms_my_teacher_guardian_ids() AS teacher_guardians,
            public.sms_my_accessible_invoice_ids() AS invoices,
            public.sms_my_accessible_payment_ids() AS payments
        `;
        const row = rows[0]!;
        return {
          guardians: row.guardians ?? [],
          guardianStudents: row.guardian_students ?? [],
          accessibleStudents: row.accessible_students ?? [],
          teacherStudents: row.teacher_students ?? [],
          teacherGuardians: row.teacher_guardians ?? [],
          invoices: row.invoices ?? [],
          payments: row.payments ?? [],
        };
      });

    try {
      const parentAHelpers = await readHelpers(setup.parentAUserId, [ROLE_CODES.PARENT]);
      expect(parentAHelpers.guardians).toEqual([setup.parentAGuardianId]);
      expect(parentAHelpers.guardianStudents).toContain(setup.studentA.id);
      expect(parentAHelpers.guardianStudents).not.toContain(studentBId);
      expect(parentAHelpers.accessibleStudents).not.toContain(studentBId);
      expect(parentAHelpers.invoices).not.toContain(invoiceBId);
      expect(parentAHelpers.teacherStudents).toEqual([]);

      const parentBHelpers = await readHelpers(parentBUserId, [ROLE_CODES.PARENT]);
      expect(parentBHelpers.guardians).toEqual([guardianBId]);
      expect(parentBHelpers.guardianStudents).toEqual([studentBId]);
      expect(parentBHelpers.accessibleStudents).toEqual([studentBId]);
      expect(parentBHelpers.invoices).toEqual([invoiceBId]);
      expect(parentBHelpers.guardianStudents).not.toContain(setup.studentA.id);

      const teacher1Helpers = await readHelpers(setup.teacher1UserId, [ROLE_CODES.TEACHER]);
      expect(teacher1Helpers.teacherStudents).toContain(setup.studentA.id);
      expect(teacher1Helpers.teacherStudents).not.toContain(studentBId);
      expect(teacher1Helpers.teacherGuardians).toContain(setup.parentAGuardianId);
      expect(teacher1Helpers.teacherGuardians).not.toContain(guardianBId);
      expect(teacher1Helpers.invoices).toEqual([]);

      const teacher2Helpers = await readHelpers(teacher2UserId, [ROLE_CODES.TEACHER]);
      expect(teacher2Helpers.teacherStudents).toContain(studentBId);
      expect(teacher2Helpers.teacherStudents).not.toContain(setup.studentA.id);
      expect(teacher2Helpers.teacherGuardians).toContain(guardianBId);
      expect(teacher2Helpers.teacherGuardians).not.toContain(setup.parentAGuardianId);

      if (setup.studentA.userId) {
        const studentAHelpers = await readHelpers(setup.studentA.userId, [ROLE_CODES.STUDENT]);
        expect(studentAHelpers.guardians).toEqual([]);
        expect(studentAHelpers.accessibleStudents).toEqual([setup.studentA.id]);
        expect(studentAHelpers.accessibleStudents).not.toContain(studentBId);
        expect(studentAHelpers.invoices).not.toContain(invoiceBId);
      }

      // Direct table queries as Parent B vs Parent A remain strictly disjoint
      const [parentBVisibleInvoices, parentAVisibleStudentB] = await Promise.all([
        appPrisma.withRlsContext({ userId: parentBUserId, roleCodes: [ROLE_CODES.PARENT] }, (tx) =>
          tx.invoice.findMany({ select: { id: true } }),
        ),
        appPrisma.withRlsContext({ userId: setup.parentAUserId, roleCodes: [ROLE_CODES.PARENT] }, (tx) =>
          tx.student.findMany({ where: { id: studentBId }, select: { id: true } }),
        ),
      ]);
      expect(parentBVisibleInvoices.map((i) => i.id)).toEqual([invoiceBId]);
      expect(parentAVisibleStudentB).toEqual([]);

      // Unset session GUCs across helpers return zero IDs
      const unset = await appPrisma.$transaction(async (tx) => {
        const [r] = await tx.$queryRaw<Array<{ g: string[] | null; s: string[] | null; i: string[] | null }>>`
          SELECT
            public.sms_my_guardian_ids() AS g,
            public.sms_my_accessible_student_ids() AS s,
            public.sms_my_accessible_invoice_ids() AS i
        `;
        return r!;
      });
      expect(unset.g ?? []).toEqual([]);
      expect(unset.s ?? []).toEqual([]);
      expect(unset.i ?? []).toEqual([]);
    } finally {
      await migratorPrisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.user_id', ${actorSystem}, true)`;
        await tx.$executeRaw`SELECT set_config('app.role_codes', 'PRINCIPAL,ADMISSIONS,ACCOUNTANT,ACADEMIC_COORDINATOR,SYSTEM_AUTH', true)`;
        await tx.classSubjectTeacher.deleteMany({ where: { staffProfileId: teacher2StaffId } });
        await tx.subject.deleteMany({ where: { id: setup.subjectIsoId } });
        await tx.staffProfile.deleteMany({ where: { id: teacher2StaffId } });
        await tx.user.deleteMany({ where: { id: teacher2UserId } });
        await tx.invoice.deleteMany({ where: { id: invoiceBId } });
        await tx.studentEnrollment.deleteMany({ where: { studentId: studentBId } });
        await tx.studentGuardian.deleteMany({ where: { studentId: studentBId } });
        await tx.student.deleteMany({ where: { id: studentBId } });
        await tx.guardian.deleteMany({ where: { id: guardianBId } });
        await tx.user.deleteMany({ where: { id: parentBUserId } });
      });
    }
  });
});
