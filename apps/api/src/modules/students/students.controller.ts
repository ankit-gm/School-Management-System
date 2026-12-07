import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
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
  createStudentSchema,
  paginationQuerySchema,
  presignDocumentUploadSchema,
  recordParentalConsentSchema,
  RESOURCES,
  updateStudentSchema,
  type CreateStudentInput,
  type PaginationQuery,
  type PresignDocumentUploadInput,
  type RecordParentalConsentInput,
  type UpdateStudentInput,
} from '@sms/shared';
import type { Request } from 'express';
import { CheckPolicies, CurrentUser, type AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { StudentsService } from './students.service';

@ApiTags('Students')
@Controller('students')
export class StudentsController {
  constructor(private readonly studentsService: StudentsService) {}

  @Get('class-sections')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List class sections accessible to the current user' })
  listClassSections(@CurrentUser() actor: AuthenticatedUser) {
    return this.studentsService.listClassSections(actor);
  }

  @Get()
  @CheckPolicies({ resource: RESOURCES.STUDENTS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List students within caller RBAC/ABAC & RLS scope' })
  listStudents(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query: PaginationQuery,
  ) {
    return this.studentsService.listStudents(actor, query);
  }

  @Get(':id')
  @CheckPolicies({ resource: RESOURCES.STUDENTS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Get student profile (includes healthAlert for authorized teachers/parents)' })
  getStudent(@CurrentUser() actor: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.studentsService.getStudent(actor, id);
  }

  @Get(':id/sensitive')
  @CheckPolicies({ resource: RESOURCES.STUDENTS_SENSITIVE, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Get decrypted sensitive student PII (govt ID, medical notes) — audit logged' })
  getStudentSensitive(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-break-glass-justification') headerJust: string | undefined,
    @Query('justification') queryJust: string | undefined,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.studentsService.getStudentSensitive(actor, id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
      justification: headerJust ?? queryJust,
    });
  }

  @Post()
  @CheckPolicies({ resource: RESOURCES.STUDENTS, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Create student, initial enrollment, and optional guardian/parental consent' })
  createStudent(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createStudentSchema)) body: CreateStudentInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.studentsService.createStudent(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Patch(':id')
  @CheckPolicies({ resource: RESOURCES.STUDENTS, action: ACTIONS.UPDATE })
  @ApiOperation({ summary: 'Update student profile' })
  updateStudent(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateStudentSchema)) body: UpdateStudentInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.studentsService.updateStudent(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Delete(':id')
  @CheckPolicies({ resource: RESOURCES.STUDENTS, action: ACTIONS.DELETE })
  @ApiOperation({ summary: 'Soft-delete student' })
  deleteStudent(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.studentsService.deleteStudent(actor, id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post(':id/consents')
  @CheckPolicies({ resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Record verifiable DPDP Act parental consent' })
  recordParentalConsent(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) studentId: string,
    @Body(new ZodValidationPipe(recordParentalConsentSchema)) body: RecordParentalConsentInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.studentsService.recordParentalConsent(actor, studentId, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post(':id/documents/presign')
  @CheckPolicies({ resource: RESOURCES.STUDENTS_SENSITIVE, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Issue presigned S3/MinIO PUT URL for student document upload' })
  presignUpload(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) studentId: string,
    @Body(new ZodValidationPipe(presignDocumentUploadSchema)) body: PresignDocumentUploadInput,
  ) {
    return this.studentsService.presignDocumentUpload(actor, studentId, body);
  }

  @Get(':id/documents/:docId/download')
  @CheckPolicies({ resource: RESOURCES.STUDENTS_SENSITIVE, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Issue short-lived presigned GET URL for student document' })
  downloadDocument(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) studentId: string,
    @Param('docId', ParseUUIDPipe) docId: string,
  ) {
    return this.studentsService.getDocumentDownloadUrl(actor, studentId, docId);
  }
}
