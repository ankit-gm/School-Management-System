import { Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ACTIONS,
  listAttendanceQuerySchema,
  markBulkAttendanceSchema,
  RESOURCES,
  type ListAttendanceQuery,
  type MarkBulkAttendanceInput,
} from '@sms/shared';
import type { Request } from 'express';
import { CheckPolicies, CurrentUser, type AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AttendanceService } from './attendance.service';

@ApiTags('Attendance')
@Controller('attendance')
export class AttendanceController {
  constructor(private readonly attendanceService: AttendanceService) {}

  @Post('bulk')
  @CheckPolicies({ resource: RESOURCES.ATTENDANCE, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Submit daily or period-wise bulk attendance for a class section' })
  markBulk(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(markBulkAttendanceSchema)) body: MarkBulkAttendanceInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.attendanceService.markBulkAttendance(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get()
  @CheckPolicies({ resource: RESOURCES.ATTENDANCE, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Query attendance records within caller RBAC/ABAC & RLS scope' })
  listAttendance(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(listAttendanceQuerySchema)) query: ListAttendanceQuery,
  ) {
    return this.attendanceService.listAttendance(actor, query);
  }
}
