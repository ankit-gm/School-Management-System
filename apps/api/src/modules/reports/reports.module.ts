import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ReportsExportProcessor } from './reports-export.processor';
import { ReportsController } from './reports.controller';
import { ReportsRepository } from './reports.repository';
import { ReportsService } from './reports.service';

@Module({
  imports: [BullModule.registerQueue({ name: 'reports-export' })],
  controllers: [ReportsController],
  providers: [ReportsRepository, ReportsService, ReportsExportProcessor],
  exports: [ReportsService],
})
export class ReportsModule {}
