import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ACTIONS,
  createExamSchema,
  listExamsQuerySchema,
  RESOURCES,
  reviseExamResultSchema,
  updateGradeScaleSchema,
  upsertExamResultsSchema,
  type CreateExamInput,
  type ListExamsQuery,
  type ReviseExamResultInput,
  type UpdateGradeScaleInput,
  type UpsertExamResultsInput,
} from '@sms/shared';
import type { Request, Response } from 'express';
import { CheckPolicies, CurrentUser, type AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ExamsService } from './exams.service';

@ApiTags('Exams & Grades')
@Controller('exams')
export class ExamsController {
  constructor(private readonly examsService: ExamsService) {}

  @Get('grade-scale')
  @CheckPolicies({ resource: RESOURCES.EXAMS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Get active configurable grade boundaries' })
  getGradeScale() {
    return this.examsService.getGradeScale();
  }

  @Put('grade-scale')
  @CheckPolicies({ resource: RESOURCES.EXAMS, action: ACTIONS.MANAGE })
  @ApiOperation({ summary: 'Configure school grade boundaries' })
  updateGradeScale(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(updateGradeScaleSchema)) body: UpdateGradeScaleInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.examsService.updateGradeScale(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get()
  @CheckPolicies({ resource: RESOURCES.EXAMS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List exams (unpublished drafts hidden from parents/students)' })
  listExams(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(listExamsQuerySchema)) query: ListExamsQuery,
  ) {
    return this.examsService.listExams(actor, query);
  }

  @Post()
  @CheckPolicies({ resource: RESOURCES.EXAMS, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Create a new exam and schedule subject papers' })
  createExam(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createExamSchema)) body: CreateExamInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.examsService.createExam(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('results/bulk')
  @CheckPolicies({ resource: RESOURCES.GRADES, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Enter/update marks for unpublished exams (locked after publish)' })
  upsertResults(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertExamResultsSchema)) body: UpsertExamResultsInput,
    @Headers('x-break-glass-justification') headerJust: string | undefined,
    @Query('justification') queryJust: string | undefined,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.examsService.upsertResults(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
      justification: headerJust ?? queryJust,
    });
  }

  @Post('results/:resultId/revise')
  @CheckPolicies({ resource: RESOURCES.GRADES, action: ACTIONS.MANAGE })
  @ApiOperation({ summary: 'Revise locked published marks with mandatory reason & old/new audit log' })
  reviseResult(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('resultId', ParseUUIDPipe) resultId: string,
    @Body(new ZodValidationPipe(reviseExamResultSchema)) body: ReviseExamResultInput,
    @Headers('x-break-glass-justification') headerJust: string | undefined,
    @Query('justification') queryJust: string | undefined,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.examsService.reviseResult(actor, resultId, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
      justification: headerJust ?? queryJust,
    });
  }

  @Post(':id/publish')
  @CheckPolicies({ resource: RESOURCES.GRADES, action: ACTIONS.MANAGE })
  @ApiOperation({ summary: 'Publish exam results, lock marks, and generate ranked report cards' })
  publishExam(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.examsService.publishExam(actor, id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get(':id/results')
  @CheckPolicies({ resource: RESOURCES.GRADES, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Get exam results within RBAC/RLS scope (published only for Parent/Student)' })
  listResults(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-break-glass-justification') headerJust: string | undefined,
    @Query('justification') queryJust: string | undefined,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.examsService.listResults(actor, id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
      justification: headerJust ?? queryJust,
    });
  }

  @Get(':id/report-cards')
  @CheckPolicies({ resource: RESOURCES.GRADES, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List report cards for an exam (published only for Parent/Student)' })
  listReportCards(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-break-glass-justification') headerJust: string | undefined,
    @Query('justification') queryJust: string | undefined,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.examsService.listReportCards(actor, id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
      justification: headerJust ?? queryJust,
    });
  }

  @Get(':id/report-cards/:studentId/pdf')
  @CheckPolicies({ resource: RESOURCES.GRADES, action: ACTIONS.EXPORT })
  @ApiOperation({ summary: 'Download PDF report card for a student in a published exam' })
  async downloadReportCardPdf(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) examId: string,
    @Param('studentId', ParseUUIDPipe) studentId: string,
    @Headers('x-break-glass-justification') headerJust: string | undefined,
    @Query('justification') queryJust: string | undefined,
    @Req() req: Request & { requestId?: string },
    @Res() res: Response,
  ) {
    const { fileName, buffer } = await this.examsService.generateReportCardPdf(
      actor,
      examId,
      studentId,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
        requestId: req.requestId,
        justification: headerJust ?? queryJust,
      },
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  }
}
