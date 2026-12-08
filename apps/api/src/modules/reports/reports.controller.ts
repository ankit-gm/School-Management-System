import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ACTIONS,
  createReportExportJobSchema,
  RESOURCES,
  runReportQuerySchema,
  type CreateReportExportJobInput,
  type RunReportQueryInput,
} from '@sms/shared';
import type { Request, Response } from 'express';
import {
  CheckPolicies,
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ReportsService } from './reports.service';

@ApiTags('Reports & Analytics')
@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('catalog')
  @CheckPolicies({ resource: RESOURCES.REPORTS_ANALYTICS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List fixed report definitions permitted for the caller role' })
  getCatalog(@CurrentUser() actor: AuthenticatedUser) {
    return this.reportsService.getCatalogForActor(actor);
  }

  @Get('run')
  @CheckPolicies({ resource: RESOURCES.REPORTS_ANALYTICS, action: ACTIONS.READ })
  @ApiOperation({
    summary:
      'Execute a fixed catalog report strictly under the requesting user RLS context (with small-group suppression)',
  })
  runReport(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(runReportQuerySchema)) query: RunReportQueryInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.reportsService.runReport(actor, query, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('export')
  @CheckPolicies({ resource: RESOURCES.REPORTS_ANALYTICS, action: ACTIONS.EXPORT })
  @ApiOperation({
    summary:
      'Export fixed catalog report as formula-sanitized CSV under caller RLS context (row-capped, sensitive fields excluded)',
  })
  async exportCsv(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(runReportQuerySchema)) query: RunReportQueryInput,
    @Req() req: Request & { requestId?: string },
    @Res() res: Response,
  ) {
    const out = await this.reportsService.exportReportCsv(actor, query, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${out.fileName}"`);
    res.send(out.csv);
  }

  @Post('export-jobs')
  @CheckPolicies({ resource: RESOURCES.REPORTS_ANALYTICS, action: ACTIONS.EXPORT })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Queue async large report export under requesting user RLS context' })
  createExportJob(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createReportExportJobSchema)) body: CreateReportExportJobInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.reportsService.enqueueExportJob(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('export-jobs')
  @CheckPolicies({ resource: RESOURCES.REPORTS_ANALYTICS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List report export jobs owned by caller' })
  listExportJobs(@CurrentUser() actor: AuthenticatedUser) {
    return this.reportsService.listMyExportJobs(actor);
  }

  @Get('export-jobs/:id/download')
  @CheckPolicies({ resource: RESOURCES.REPORTS_ANALYTICS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Get expiring signed attachment URL for completed report export job' })
  downloadExportJob(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.reportsService.getExportJobDownloadUrl(actor, id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }
}
