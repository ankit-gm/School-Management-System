import { PrismaClient } from '@prisma/client';
import { ROLE_CODES } from '@sms/shared';
import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/common/prisma/prisma.service';

function withSingleConnectionPool(rawUrl: string): string {
  const url = new URL(rawUrl);
  url.searchParams.set('connection_limit', '1');
  url.searchParams.set('pool_timeout', '15');
  return url.toString();
}

describe('PostgreSQL RLS Transaction-Local Pooling Safety (1-Connection Pool) (e2e)', () => {
  const baseAppUrl =
    process.env['DATABASE_URL'] ??
    'postgresql://sms_app:dev_app_password@localhost:5432/sms_db?schema=public';
  const migratorUrl =
    process.env['DIRECT_MIGRATION_URL'] ??
    'postgresql://sms_migrator:dev_migrator_password@localhost:5432/sms_db?schema=public';

  let poolPrisma: PrismaService;
  let migratorPrisma: PrismaClient;

  const p1UserId = randomUUID();
  const p2UserId = randomUUID();
  const s1UserId = randomUUID();
  const s2UserId = randomUUID();
  const g1Id = randomUUID();
  const g2Id = randomUUID();
  const stu1Id = randomUUID();
  const stu2Id = randomUUID();
  const principalActorId = randomUUID();
  const createdUserIds = [p1UserId, p2UserId, s1UserId, s2UserId];

  beforeAll(async () => {
    migratorPrisma = new PrismaClient({ datasources: { db: { url: migratorUrl } } });
    await migratorPrisma.$connect();

    await migratorPrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${principalActorId}, true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN,PRINCIPAL,ADMISSIONS', true)`;

      const tag = randomUUID().slice(0, 8);
      await tx.user.createMany({
        data: [
          { id: p1UserId, email: `pool.p1.${tag}@test.invalid`, passwordHash: 'x', firstName: 'Pool', lastName: 'Parent1' },
          { id: p2UserId, email: `pool.p2.${tag}@test.invalid`, passwordHash: 'x', firstName: 'Pool', lastName: 'Parent2' },
          { id: s1UserId, email: `pool.s1.${tag}@test.invalid`, passwordHash: 'x', firstName: 'Pool', lastName: 'Student1' },
          { id: s2UserId, email: `pool.s2.${tag}@test.invalid`, passwordHash: 'x', firstName: 'Pool', lastName: 'Student2' },
        ],
      });

      await tx.guardian.createMany({
        data: [
          { id: g1Id, userId: p1UserId, firstName: 'Pool', lastName: 'Parent1', phone: '+919000000001' },
          { id: g2Id, userId: p2UserId, firstName: 'Pool', lastName: 'Parent2', phone: '+919000000002' },
        ],
      });

      await tx.student.createMany({
        data: [
          {
            id: stu1Id,
            admissionNumber: `POOL-${tag}-1`,
            userId: s1UserId,
            firstName: 'Pool',
            lastName: 'ChildOne',
            dob: new Date('2015-01-01T00:00:00Z'),
            gender: 'FEMALE',
          },
          {
            id: stu2Id,
            admissionNumber: `POOL-${tag}-2`,
            userId: s2UserId,
            firstName: 'Pool',
            lastName: 'ChildTwo',
            dob: new Date('2015-01-02T00:00:00Z'),
            gender: 'MALE',
          },
        ],
      });

      await tx.studentGuardian.createMany({
        data: [
          { studentId: stu1Id, guardianId: g1Id, relationship: 'MOTHER', isPrimary: true },
          { studentId: stu2Id, guardianId: g2Id, relationship: 'FATHER', isPrimary: true },
        ],
      });
    });

    poolPrisma = new PrismaService({
      datasources: { db: { url: withSingleConnectionPool(baseAppUrl) } },
    });
    await poolPrisma.$connect();
  });

  afterAll(async () => {
    if (poolPrisma) {
      await poolPrisma.$disconnect();
    }
    if (migratorPrisma) {
      await migratorPrisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.user_id', ${principalActorId}, true)`;
        await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN,PRINCIPAL,SYSTEM_PRIVACY', true)`;
        await tx.studentGuardian.deleteMany({ where: { studentId: { in: [stu1Id, stu2Id] } } });
        await tx.student.deleteMany({ where: { id: { in: [stu1Id, stu2Id] } } });
        await tx.guardian.deleteMany({ where: { id: { in: [g1Id, g2Id] } } });
        await tx.user.deleteMany({ where: { id: { in: createdUserIds } } });
      });
      await migratorPrisma.$disconnect();
    }
  });

  it('proves a 1-connection sms_app pool never leaks RLS context across alternating users or rollbacks', async () => {
    const [roleInfo] = await poolPrisma.$queryRaw<
      Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>
    >`SELECT current_user::text, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    expect(roleInfo?.rolsuper).toBe(false);
    expect(roleInfo?.rolbypassrls).toBe(false);

    const pids: number[] = [];

    const runAsParent = async (userId: string) =>
      poolPrisma.withRlsContext(
        { userId, roleCodes: [ROLE_CODES.PARENT] },
        async (tx) => {
          const [pidRow] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
          pids.push(pidRow!.pid);
          const rows = await tx.student.findMany({
            where: { id: { in: [stu1Id, stu2Id] } },
            select: { id: true },
          });
          return rows.map((r) => r.id);
        },
      );

    const runAsStudent = async (userId: string) =>
      poolPrisma.withRlsContext(
        { userId, roleCodes: [ROLE_CODES.STUDENT] },
        async (tx) => {
          const [pidRow] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
          pids.push(pidRow!.pid);
          const rows = await tx.student.findMany({
            where: { id: { in: [stu1Id, stu2Id] } },
            select: { id: true },
          });
          return rows.map((r) => r.id);
        },
      );

    // Interleaved alternating requests queued through the single physical Postgres connection
    const operations = await Promise.all([
      runAsParent(p1UserId),
      runAsParent(p2UserId),
      runAsStudent(s1UserId),
      runAsParent(p1UserId),
      runAsStudent(s2UserId),
      runAsParent(p2UserId),
      poolPrisma.student.findMany({ where: { id: { in: [stu1Id, stu2Id] } }, select: { id: true } }),
      runAsParent(p1UserId),
      runAsParent(p2UserId),
    ]);

    expect(operations[0]).toEqual([stu1Id]);
    expect(operations[1]).toEqual([stu2Id]);
    expect(operations[2]).toEqual([stu1Id]);
    expect(operations[3]).toEqual([stu1Id]);
    expect(operations[4]).toEqual([stu2Id]);
    expect(operations[5]).toEqual([stu2Id]);
    expect(operations[6]).toEqual([]); // No session context returns 0 rows
    expect(operations[7]).toEqual([stu1Id]);
    expect(operations[8]).toEqual([stu2Id]);

    // Rollback leakage check: abort an elevated PRINCIPAL transaction mid-flight on the single connection
    await expect(
      poolPrisma.withRlsContext(
        { userId: principalActorId, roleCodes: [ROLE_CODES.PRINCIPAL] },
        async (tx) => {
          const [pidRow] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
          pids.push(pidRow!.pid);
          const visible = await tx.student.findMany({
            where: { id: { in: [stu1Id, stu2Id] } },
            select: { id: true },
          });
          expect(visible).toHaveLength(2);
          throw new Error('Simulated mid-transaction failure');
        },
      ),
    ).rejects.toThrow('Simulated mid-transaction failure');

    // Immediately reuse the same single connection without calling set_config
    const [postAbortState] = await poolPrisma.$queryRaw<
      Array<{ pid: number; uid: string | null; roles: string | null }>
    >`SELECT pg_backend_pid() AS pid, NULLIF(current_setting('app.user_id', true), '') AS uid, NULLIF(current_setting('app.role_codes', true), '') AS roles`;
    pids.push(postAbortState!.pid);
    expect(postAbortState?.uid).toBeNull();
    expect(postAbortState?.roles).toBeNull();

    const leakedRows = await poolPrisma.student.findMany({
      where: { id: { in: [stu1Id, stu2Id] } },
      select: { id: true },
    });
    expect(leakedRows).toEqual([]);

    // Confirm all operations genuinely executed over 1 reused Postgres backend connection
    expect(new Set(pids).size).toBe(1);
  });
});
