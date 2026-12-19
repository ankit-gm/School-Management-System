import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

export interface RlsActorContext {
  userId: string;
  roleCodes: string[];
}

export async function executeWithRlsContext<T>(
  client: PrismaClient,
  actor: RlsActorContext,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (!actor.userId || actor.roleCodes.length === 0) {
    throw new Error('Invalid RLS actor context: userId and roleCodes are required');
  }
  for (const code of actor.roleCodes) {
    if (!/^[A-Z0-9_]+$/.test(code)) {
      throw new Error(`Invalid RLS role code format: ${code}`);
    }
  }
  return client.$transaction(
    async (tx) => {
      const rolesCsv = actor.roleCodes.join(',');
      await tx.$executeRaw`SELECT set_config('app.user_id', ${actor.userId}, true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', ${rolesCsv}, true)`;
      return fn(tx);
    },
    { maxWait: 10_000, timeout: 15_000 },
  );
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Executes database operations inside a transaction with PostgreSQL session GUCs
   * (`app.user_id` and `app.role_codes`) set locally so FORCE ROW LEVEL SECURITY
   * policies enforce tenant/role scoping at the DB layer.
   */
  withRlsContext<T>(
    actor: RlsActorContext,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return executeWithRlsContext(this, actor, fn);
  }
}
