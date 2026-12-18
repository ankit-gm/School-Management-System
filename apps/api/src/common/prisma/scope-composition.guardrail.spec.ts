import { ForbiddenException } from '@nestjs/common';
import { ACTIONS, RESOURCES, ROLE_CODES, SCOPES } from '@sms/shared';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AcademicsRepository } from '../../modules/academics/academics.repository';
import { AcademicsService } from '../../modules/academics/academics.service';
import { AttendanceRepository } from '../../modules/attendance/attendance.repository';
import { AttendanceService } from '../../modules/attendance/attendance.service';
import { ExamsRepository } from '../../modules/exams/exams.repository';
import { ExamsService } from '../../modules/exams/exams.service';
import { FeesRepository } from '../../modules/fees/fees.repository';
import { FeesService } from '../../modules/fees/fees.service';
import { ReportsService } from '../../modules/reports/reports.service';
import { StaffRepository } from '../../modules/staff/staff.repository';
import { StaffService } from '../../modules/staff/staff.service';
import { StudentsRepository } from '../../modules/students/students.repository';
import { StudentsService } from '../../modules/students/students.service';
import type { AuthenticatedUser } from '../decorators/auth.decorators';

function collectRepoFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...collectRepoFiles(full));
    } else if (entry.endsWith('.repository.ts')) {
      files.push(full);
    }
  }
  return files;
}

describe('Scope AND-Composition Guardrail & Anti-Widening Tests', () => {
  it('forbids spreading scope objects into Prisma where clauses across every repository', () => {
    const modulesDir = join(__dirname, '../../modules');
    const repoFiles = collectRepoFiles(modulesDir);
    expect(repoFiles.length).toBeGreaterThanOrEqual(10);

    const forbiddenSpreadRegex =
      /\.\.\.(?:[a-zA-Z0-9_]*\.)?(?:[a-zA-Z0-9_]*[Ss]cope[a-zA-Z0-9_]*|allowedClassSectionIds|ownOnly)/;
    for (const file of repoFiles) {
      const src = readFileSync(file, 'utf8');
      expect(
        forbiddenSpreadRegex.test(src),
        `Repository ${file} spreads a scope filter instead of composing { AND: [...] }`,
      ).toBe(false);
    }
  });

  const parentActor: AuthenticatedUser = {
    userId: 'parent-user-1',
    sessionId: 'sess-1',
    email: 'parent@school.local',
    mfaVerified: false,
    tokenPurpose: 'access',
    roleCodes: [ROLE_CODES.PARENT],
    permissions: [
      { resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.OWN_CHILDREN },
      { resource: RESOURCES.ATTENDANCE, action: ACTIONS.READ, scope: SCOPES.OWN_CHILDREN },
      { resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.READ, scope: SCOPES.OWN_CHILDREN },
      { resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.CREATE, scope: SCOPES.OWN_CHILDREN },
      { resource: RESOURCES.GRADES, action: ACTIONS.READ, scope: SCOPES.OWN_CHILDREN },
      { resource: RESOURCES.GRADES, action: ACTIONS.EXPORT, scope: SCOPES.OWN_CHILDREN },
      { resource: RESOURCES.TIMETABLE, action: ACTIONS.READ, scope: SCOPES.OWN_CHILDREN },
    ],
    guardianId: 'guardian-1',
    childStudentIds: ['child-1'],
  };

  it('StudentsRepository & StudentsService compose AND so conflicting id never widens access', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const tx = { student: { findFirst } };
    const prisma = { withRlsContext: vi.fn((_a, fn) => fn(tx)) };
    const repo = new StudentsRepository(prisma as never);
    const service = new StudentsService(repo, {} as never, {} as never, { log: vi.fn() } as never);

    await expect(service.getStudent(parentActor, 'other-child-999')).rejects.toThrow(/not found/i);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            expect.objectContaining({
              guardians: expect.anything(),
            }),
            { id: 'other-child-999', deletedAt: null },
          ],
        },
      }),
    );
  });

  it('AttendanceRepository & AttendanceService preserve OWN_CHILDREN scope when caller filters by conflicting studentId', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const tx = { attendanceRecord: { findMany } };
    const prisma = { withRlsContext: vi.fn((_a, fn) => fn(tx)) };
    const repo = new AttendanceRepository(prisma as never);
    const service = new AttendanceService(
      repo,
      { log: vi.fn() } as never,
      { add: vi.fn() } as never,
    );

    await service.listAttendance(parentActor, { page: 1, limit: 20, studentId: 'other-child-999' });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { student: { guardians: expect.anything() } },
            expect.objectContaining({ studentId: 'other-child-999' }),
          ],
        },
      }),
    );
  });

  it('FeesRepository & FeesService compose AND on invoice lookup and listInvoices', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const findMany = vi.fn().mockResolvedValue([]);
    const tx = { invoice: { findFirst, findMany } };
    const prisma = { withRlsContext: vi.fn((_a, fn) => fn(tx)) };
    const repo = new FeesRepository(prisma as never);
    const service = new FeesService(
      repo,
      { log: vi.fn() } as never,
      {} as never,
      {} as never,
      { get: vi.fn().mockReturnValue(1000) } as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.createRazorpayOrder(parentActor, 'other-inv-999', { idempotencyKey: 'idem-1' }, {}),
    ).rejects.toThrow(/not found/i);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { studentId: { in: ['child-1'] } },
            { id: 'other-inv-999', deletedAt: null },
          ],
        },
      }),
    );

    await service.listInvoices(parentActor);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [{ studentId: { in: ['child-1'] } }, { deletedAt: null }],
        },
      }),
    );
  });

  it('ExamsRepository & ExamsService compose AND so conflicting studentId cannot escape OWN_CHILDREN report card scope', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const tx = { reportCard: { findFirst } };
    const prisma = { withRlsContext: vi.fn((_a, fn) => fn(tx)) };
    const repo = new ExamsRepository(prisma as never);
    const service = new ExamsService(repo, { log: vi.fn() } as never, {} as never);

    await expect(
      service.generateReportCardPdf(parentActor, 'exam-1', 'other-child-999', {}),
    ).rejects.toThrow(/not found/i);

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { studentId: { in: ['child-1'] } },
            expect.objectContaining({
              examId: 'exam-1',
              studentId: 'other-child-999',
              publishedAt: { not: null },
            }),
          ],
        },
      }),
    );
  });

  it('AcademicsRepository & AcademicsService block conflicting classSectionId and intersect allowedClassSectionIds via AND', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const tx = { timetableSlot: { findMany } };
    const prisma = { withRlsContext: vi.fn((_a, fn) => fn(tx)) };
    const repo = new AcademicsRepository(prisma as never);
    const audit = { log: vi.fn().mockResolvedValue(undefined) };
    const service = new AcademicsService(repo, audit as never);

    vi.spyOn(repo, 'getScopedClassSectionIds').mockResolvedValue(['sec-5a']);
    await expect(
      service.listTimetableSlots(parentActor, { page: 1, limit: 50, classSectionId: 'sec-6a' }, {}),
    ).rejects.toThrow(ForbiddenException);

    await repo.listTimetableSlots(
      { userId: 'teacher-1', roleCodes: [ROLE_CODES.TEACHER] },
      { page: 1, limit: 50, classSectionId: 'sec-6a', allowedClassSectionIds: ['sec-5a'] },
    );
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: expect.arrayContaining([
            { classSectionId: 'sec-6a' },
            { classSectionId: { in: ['sec-5a'] } },
          ]),
        },
      }),
    );
  });

  it('StaffRepository & ReportsService compose AND / reject conflicting filters outside caller scope', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const count = vi.fn().mockResolvedValue(0);
    const tx = { staffProfile: { findMany, count } };
    const prisma = { withRlsContext: vi.fn((_a, fn) => fn(tx)) };
    const staffRepo = new StaffRepository(prisma as never);
    const staffService = new StaffService(
      staffRepo,
      {} as never,
      { log: vi.fn() } as never,
      {} as never,
      {} as never,
      { add: vi.fn() } as never,
      { get: vi.fn().mockReturnValue(7) } as never,
    );

    const teacherStaffActor: AuthenticatedUser = {
      userId: 'teacher-user-1',
      sessionId: 'sess-t1',
      email: 'teacher@school.local',
      mfaVerified: false,
      tokenPurpose: 'access',
      roleCodes: [ROLE_CODES.TEACHER],
      permissions: [{ resource: RESOURCES.STAFF, action: ACTIONS.READ, scope: SCOPES.OWN }],
      staffProfileId: 'staff-1',
    };

    await staffService.listStaff(teacherStaffActor, { page: 1, limit: 20, department: 'Finance' });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: expect.arrayContaining([{ deletedAt: null }, { userId: 'teacher-user-1' }]),
        },
      }),
    );

    const reportsRepo = {
      isTeacherAssignedToClassSection: vi.fn().mockResolvedValue(false),
    };
    const reportsService = new ReportsService(
      reportsRepo as never,
      {} as never,
      { log: vi.fn() } as never,
      { add: vi.fn() } as never,
    );
    await expect(
      reportsService.runReport(
        {
          userId: 'teacher-user-1',
          sessionId: 'sess-t1',
          email: 'teacher@school.local',
          mfaVerified: false,
          tokenPurpose: 'access',
          roleCodes: [ROLE_CODES.TEACHER],
          permissions: [],
          staffProfileId: 'staff-1',
        },
        { reportKey: 'ATTENDANCE_SUMMARY', classSectionId: 'sec-6a', limit: 50 },
        {},
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
