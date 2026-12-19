import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PublicContentModule } from '../public-content/public-content.module';
import { ContentPiiScannerService } from './content-pii-scanner.service';
import {
  CONTENT_SCHEDULER_QUEUE,
  ContentSchedulerProcessor,
} from './content-scheduler.processor';
import { ContentController } from './content.controller';
import { ContentRepository } from './content.repository';
import { ContentService } from './content.service';

@Module({
  imports: [
    AuditModule,
    PublicContentModule,
    BullModule.registerQueue({ name: CONTENT_SCHEDULER_QUEUE }),
  ],
  controllers: [ContentController],
  providers: [
    ContentRepository,
    ContentPiiScannerService,
    ContentService,
    ContentSchedulerProcessor,
  ],
})
export class ContentModule {}
