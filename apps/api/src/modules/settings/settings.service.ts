import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { RESOURCES, type UpdateMakerCheckerThresholdInput } from '@sms/shared';
import type { AppEnv } from '../../common/config/env.config';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

export const MAKER_CHECKER_SETTING_KEY = 'MAKER_CHECKER_THRESHOLD_INR';

@Injectable()
export class SettingsService {
  private readonly defaultThreshold: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    config: ConfigService<AppEnv, true>,
  ) {
    this.defaultThreshold = config.get('MAKER_CHECKER_THRESHOLD_INR', { infer: true });
  }

  async getMakerCheckerThreshold(actor: RlsActorContext): Promise<{ amountInr: number }> {
    const setting = await this.prisma.withRlsContext(actor, (tx) =>
      tx.schoolSetting.findUnique({ where: { key: MAKER_CHECKER_SETTING_KEY } }),
    );
    if (
      setting &&
      typeof setting.value === 'object' &&
      setting.value !== null &&
      typeof (setting.value as { amountInr?: unknown }).amountInr === 'number'
    ) {
      return { amountInr: (setting.value as { amountInr: number }).amountInr };
    }
    return { amountInr: this.defaultThreshold };
  }

  async updateMakerCheckerThreshold(
    actor: AuthenticatedUser,
    input: UpdateMakerCheckerThresholdInput,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    const rlsActor: RlsActorContext = { userId: actor.userId, roleCodes: actor.roleCodes };
    const previous = await this.getMakerCheckerThreshold(rlsActor);

    const updated = await this.prisma.withRlsContext(rlsActor, (tx) =>
      tx.schoolSetting.upsert({
        where: { key: MAKER_CHECKER_SETTING_KEY },
        update: {
          value: { amountInr: input.amountInr } as Prisma.InputJsonValue,
          updatedById: actor.userId,
        },
        create: {
          key: MAKER_CHECKER_SETTING_KEY,
          value: { amountInr: input.amountInr } as Prisma.InputJsonValue,
          updatedById: actor.userId,
        },
      }),
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'SCHOOL_SETTING_UPDATED',
      resource: RESOURCES.SCHOOL_SETTINGS,
      resourceId: updated.id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        key: MAKER_CHECKER_SETTING_KEY,
        oldValue: previous,
        newValue: { amountInr: input.amountInr },
      },
    });

    return { key: MAKER_CHECKER_SETTING_KEY, amountInr: input.amountInr };
  }
}
