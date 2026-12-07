import { Module } from '@nestjs/common';
import { ExamsController } from './exams.controller';
import { ExamsRepository } from './exams.repository';
import { ExamsService } from './exams.service';
import { ReportCardPdfService } from './report-card-pdf.service';

@Module({
  controllers: [ExamsController],
  providers: [ExamsRepository, ExamsService, ReportCardPdfService],
  exports: [ExamsService],
})
export class ExamsModule {}
