import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ACTIONS, paginationQuerySchema, RESOURCES, type PaginationQuery } from '@sms/shared';
import { CheckPolicies } from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AuditService } from './audit.service';

@ApiTags('Audit Logs')
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @CheckPolicies({ resource: RESOURCES.AUDIT_LOGS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Query immutable audit logs (Super Admin & Principal)' })
  listLogs(@Query(new ZodValidationPipe(paginationQuerySchema)) query: PaginationQuery) {
    return this.auditService.listLogs(query);
  }
}
