import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ACTIONS, paginationQuerySchema, RESOURCES } from '@sms/shared';
import { z } from 'zod';
import {
  CheckPolicies,
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AuditService } from './audit.service';

const auditLogQuerySchema = paginationQuerySchema.extend({
  resource: z.string().trim().max(64).optional(),
});

@ApiTags('Audit Logs')
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @CheckPolicies({ resource: RESOURCES.AUDIT_LOGS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Query immutable audit logs (Super Admin & Principal)' })
  listLogs(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(auditLogQuerySchema)) query: z.infer<typeof auditLogQuerySchema>,
  ) {
    return this.auditService.listLogs({ userId: user.userId, roleCodes: user.roleCodes }, query);
  }
}
