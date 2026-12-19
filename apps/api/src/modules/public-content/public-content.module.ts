import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PublicContentPurgeProcessor } from './public-content-purge.processor';
import {
  PUBLIC_CONTENT_PURGE_QUEUE,
  PublicContentPurgeService,
} from './public-content-purge.service';
import { PublicContentController } from './public-content.controller';
import { PublicContentRepository } from './public-content.repository';
import { PublicContentService } from './public-content.service';

@Module({
  imports: [
    AuditModule,
    BullModule.registerQueue({ name: PUBLIC_CONTENT_PURGE_QUEUE }),
  ],
  controllers: [PublicContentController],
  providers: [
    PublicContentRepository,
    PublicContentService,
    PublicContentPurgeService,
    PublicContentPurgeProcessor,
  ],
  exports: [PublicContentPurgeService],
})
export class PublicContentModule {}
