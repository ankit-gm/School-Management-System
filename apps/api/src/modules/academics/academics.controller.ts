import {
  Body,
  Controller,
  Delete,
  Get,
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
  assignClassTeacherSchema,
  assignSubjectTeacherSchema,
  createAcademicYearSchema,
  createClassSectionSchema,
  createGradeLevelSchema,
  createSubjectSchema,
  createSubstitutionSchema,
  createTermSchema,
  createTimetableSlotSchema,
  listTimetableQuerySchema,
  paginationQuerySchema,
  RESOURCES,
  updateAcademicYearSchema,
  updateTimetableSlotSchema,
  type AssignClassTeacherInput,
  type AssignSubjectTeacherInput,
  type CreateAcademicYearInput,
  type CreateClassSectionInput,
  type CreateGradeLevelInput,
  type CreateSubjectInput,
  type CreateSubstitutionInput,
  type CreateTermInput,
  type CreateTimetableSlotInput,
  type ListTimetableQuery,
  type PaginationQuery,
  type UpdateAcademicYearInput,
  type UpdateTimetableSlotInput,
} from '@sms/shared';
import type { Request } from 'express';
import {
  CheckPolicies,
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AcademicsService } from './academics.service';

@ApiTags('Academics & Timetable')
@Controller('academics')
export class AcademicsController {
  constructor(private readonly academicsService: AcademicsService) {}

  @Get('years')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List academic years and their terms' })
  listYears(@Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery) {
    return this.academicsService.listAcademicYears(query);
  }

  @Post('years')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Create academic year' })
  createYear(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createAcademicYearSchema)) body: CreateAcademicYearInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.createAcademicYear(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Patch('years/:id')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.UPDATE })
  @ApiOperation({ summary: 'Update academic year or promote as current' })
  updateYear(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateAcademicYearSchema)) body: UpdateAcademicYearInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.updateAcademicYear(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('terms')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List terms' })
  listTerms(
    @Query('academicYearId') academicYearId?: string,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery,
  ) {
    return this.academicsService.listTerms(academicYearId, query);
  }

  @Post('terms')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Create academic term' })
  createTerm(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createTermSchema)) body: CreateTermInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.createTerm(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('grade-levels')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List grade levels' })
  listGradeLevels(@Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery) {
    return this.academicsService.listGradeLevels(query);
  }

  @Post('grade-levels')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Create grade level' })
  createGradeLevel(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createGradeLevelSchema)) body: CreateGradeLevelInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.createGradeLevel(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('subjects')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List curriculum subjects' })
  listSubjects(@Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery) {
    return this.academicsService.listSubjects(query);
  }

  @Post('subjects')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Create curriculum subject' })
  createSubject(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createSubjectSchema)) body: CreateSubjectInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.createSubject(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('class-sections')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List class sections with homeroom & subject teacher names' })
  listClassSections(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery,
  ) {
    return this.academicsService.listClassSections(actor, query);
  }

  @Post('class-sections')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Create class section' })
  createClassSection(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createClassSectionSchema)) body: CreateClassSectionInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.createClassSection(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Patch('class-sections/:id/class-teacher')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.UPDATE })
  @ApiOperation({ summary: 'Assign or clear class homeroom teacher' })
  assignClassTeacher(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(assignClassTeacherSchema)) body: AssignClassTeacherInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.assignClassTeacher(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('class-sections/:id/subject-teachers')
  @CheckPolicies({ resource: RESOURCES.ACADEMIC_SETUP, action: ACTIONS.UPDATE })
  @ApiOperation({ summary: 'Assign teacher to a subject for a class section' })
  assignSubjectTeacher(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(assignSubjectTeacherSchema)) body: AssignSubjectTeacherInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.assignSubjectTeacher(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('timetable')
  @CheckPolicies({ resource: RESOURCES.TIMETABLE, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List timetable slots within caller RBAC/ABAC & RLS scope' })
  listTimetable(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(listTimetableQuerySchema)) query: ListTimetableQuery,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.listTimetableSlots(actor, query, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('timetable')
  @CheckPolicies({ resource: RESOURCES.TIMETABLE, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Schedule timetable slot with class & teacher conflict detection' })
  createTimetableSlot(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createTimetableSlotSchema)) body: CreateTimetableSlotInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.createTimetableSlot(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Patch('timetable/:id')
  @CheckPolicies({ resource: RESOURCES.TIMETABLE, action: ACTIONS.UPDATE })
  @ApiOperation({ summary: 'Update timetable slot with conflict validation' })
  updateTimetableSlot(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateTimetableSlotSchema)) body: UpdateTimetableSlotInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.updateTimetableSlot(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Delete('timetable/:id')
  @CheckPolicies({ resource: RESOURCES.TIMETABLE, action: ACTIONS.DELETE })
  @ApiOperation({ summary: 'Soft-delete timetable slot' })
  deleteTimetableSlot(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.deleteTimetableSlot(actor, id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('substitutions')
  @CheckPolicies({ resource: RESOURCES.TIMETABLE, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List teacher-leave timetable substitutions within scope' })
  listSubstitutions(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('date') date?: string,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery,
  ) {
    return this.academicsService.listSubstitutions(actor, date, query);
  }

  @Post('substitutions')
  @CheckPolicies({ resource: RESOURCES.TIMETABLE, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Assign substitute teacher for a timetable slot on leave date' })
  createSubstitution(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createSubstitutionSchema)) body: CreateSubstitutionInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.createSubstitution(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Delete('substitutions/:id')
  @CheckPolicies({ resource: RESOURCES.TIMETABLE, action: ACTIONS.DELETE })
  @ApiOperation({ summary: 'Cancel an assigned timetable substitution' })
  cancelSubstitution(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.academicsService.cancelSubstitution(actor, id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }
}
