import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ACTIONS,
  createStaffSchema,
  listStaffQuerySchema,
  offboardStaffSchema,
  RESOURCES,
  updateStaffSchema,
  type CreateStaffInput,
  type ListStaffQuery,
  type OffboardStaffInput,
  type UpdateStaffInput,
} from '@sms/shared';
import type { Request } from 'express';
import {
  CheckPolicies,
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { StaffService } from './staff.service';

@ApiTags('Staff')
@Controller('staff')
export class StaffController {
  constructor(private readonly staffService: StaffService) {}

  @Get()
  @CheckPolicies({ resource: RESOURCES.STAFF, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List staff profiles within caller RBAC/OWN & RLS scope (non-PII)' })
  listStaff(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(listStaffQuerySchema)) query: ListStaffQuery,
  ) {
    return this.staffService.listStaff(actor, query);
  }

  @Get('export')
  @CheckPolicies({ resource: RESOURCES.STAFF, action: ACTIONS.EXPORT })
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="staff-directory.csv"')
  @ApiOperation({ summary: 'Export non-PII staff directory CSV (audit logged)' })
  exportStaff(
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.staffService.exportStaffCsv(actor, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get(':id')
  @CheckPolicies({ resource: RESOURCES.STAFF, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Get non-sensitive staff profile' })
  getStaff(@CurrentUser() actor: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.staffService.getStaff(actor, id);
  }

  @Get(':id/sensitive')
  @CheckPolicies({ resource: RESOURCES.STAFF, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Get decrypted HR/bank/salary PII (HR/Payroll/Own only, audit logged)' })
  getStaffSensitive(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.staffService.getStaffSensitive(actor, id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post()
  @CheckPolicies({ resource: RESOURCES.STAFF, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Create staff user and encrypted HR profile' })
  createStaff(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createStaffSchema)) body: CreateStaffInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.staffService.createStaff(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Patch(':id')
  @CheckPolicies({ resource: RESOURCES.STAFF, action: ACTIONS.UPDATE })
  @ApiOperation({ summary: 'Update staff profile or status' })
  updateStaff(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateStaffSchema)) body: UpdateStaffInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.staffService.updateStaff(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post(':id/offboard')
  @CheckPolicies({ resource: RESOURCES.STAFF, action: ACTIONS.UPDATE })
  @ApiOperation({ summary: 'Offboard staff: revoke sessions/tokens, flag assignments, clear TeacherDirectory' })
  offboardStaff(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(offboardStaffSchema)) body: OffboardStaffInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.staffService.offboardStaff(actor, id, body.reason, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Delete(':id')
  @CheckPolicies({ resource: RESOURCES.STAFF, action: ACTIONS.DELETE })
  @ApiOperation({ summary: 'Soft-delete staff profile and revoke active sessions' })
  deleteStaff(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.staffService.deleteStaff(actor, id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }
}
