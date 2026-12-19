import { ForbiddenException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { ERROR_CODES } from '@sms/shared';
import type { AppEnv } from '../config/env.config';
import { executeWithRlsContext, type RlsActorContext } from './prisma.service';

const ALLOWED_PUBLIC_POOL_ROLES = new Set(['PUBLIC_CONTENT', 'PUBLIC_INBOX_INTAKE']);

/**
 * Dedicated PostgreSQL connection pool (using least-privilege `sms_public` login role)
 * strictly for unauthenticated public content and public inbox intake routes.
 * Isolates public traffic surges and enforces zero portal-table SQL grants.
 */
@Injectable()
export class PublicPrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: ConfigService<AppEnv, true>) {
    const publicUrl =
      config.get('PUBLIC_DATABASE_URL', { infer: true }) ??
      config.get('DATABASE_URL', { infer: true });
    super({
      datasources: {
        db: { url: publicUrl },
      },
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  withRlsContext<T>(
    actor: RlsActorContext,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (
      actor.roleCodes.length === 0 ||
      !actor.roleCodes.every((role) => ALLOWED_PUBLIC_POOL_ROLES.has(role))
    ) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'PublicPrismaService only accepts PUBLIC_CONTENT or PUBLIC_INBOX_INTAKE contexts',
      });
    }
    return executeWithRlsContext(this, actor, fn);
  }
}
