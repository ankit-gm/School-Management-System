import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { RunReportQueryInput } from '@sms/shared';
import type { Job } from 'bullmq';
import { ReportsService } from './reports.service';

export interface ReportsExportJobPayload {
  jobId: string;
  actorUserId: string;
  actorRoleCodes: string[];
  query: RunReportQueryInput;
  format: 'CSV' | 'JSON';
}

@Processor('reports-export')
@Injectable()
export class ReportsExportProcessor extends WorkerHost {
  constructor(private readonly reportsService: ReportsService) {
    super();
  }

  async process(job: Job<ReportsExportJobPayload>) {
    if (job.name !== 'reports-export-generate') {
      return { processed: false };
    }
    return this.reportsService.processAsyncExportJob(job.data);
  }
}
